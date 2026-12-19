import { runDuplex } from './duplex.js'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Cached node:24-bookworm-slim and python:3.13-slim manifests.
export const images = Object.freeze({
  node:'node@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9',
  python:'python@sha256:ae14d4ce8771606477a81446e7ef429edd6762305fc50c84507c1041fa8285d1'
})
const local = process.env.RELAY_WORK_DIR ? resolve(process.env.RELAY_WORK_DIR) : fileURLToPath(new URL('../../.local', import.meta.url))
const staging = join(local,'containers')
const maxIO = 64 * 1024
const maxPackage = 8 * 1024 * 1024
const error = (code, message) => Object.assign(new Error(message), {
  code, status: {timeout:504, unavailable:503, invalid_output:502, execution_failed:502}[code]
})
const unavailable = () => error('unavailable','Local container runtime unavailable.')
const invalid = () => error('invalid_output','Expected a single JSON result within 64 KiB.')
const failed = () => error('execution_failed','Agent execution failed.')
const timeout = () => error('timeout','Agent execution timed out.')

// Do not pass Relay or gateway credentials to Docker CLI processes.
function dockerEnv() {
  const keys = ['PATH','HOME','USER','LANG','TMPDIR','XDG_RUNTIME_DIR','DOCKER_CONFIG','DOCKER_CONTEXT','DOCKER_HOST']
  return Object.fromEntries(keys.filter(k => process.env[k] !== undefined).map(k => [k,process.env[k]]))
}

function docker(args, {stdin, signal, ms = 5000} = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', args, {
      env:dockerEnv(), timeout:ms, signal, killSignal:'SIGKILL', maxBuffer:maxIO, encoding:'buffer'
    }, (err, stdout, stderr) => {
      // Docker CLI errors may carry argv, input paths, or arbitrary agent output.
      if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(invalid())
      if (err?.killed && err.signal === 'SIGKILL') return reject(timeout())
      if (err || (stdin === undefined && stderr.length)) {
        return reject(stdin === undefined ? unavailable() : failed())
      }
      resolve(stdout)
    })
    child.stdin?.on('error', err => {
      if (err.code !== 'EPIPE') reject(failed())
    })
    child.stdin?.end(stdin)
  })
}

async function unpack(dir, files, check) {
  const entries = Object.entries(files)
  if (entries.length > 1024) throw failed()
  let total = 0
  for (const [name, encoded] of entries) {
    check()
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxPackage/3)*4 ||
        name.length > 4096 || /[\\\x00-\x1f]/.test(name) ||
        name.split('/').some(part => !part || part === '.' || part === '..')) throw failed()
    const bytes = Buffer.from(encoded,'base64')
    total += bytes.length
    if (total > maxPackage || encoded !== bytes.toString('base64')) throw failed()
    const dest = join(dir,name)
    const first = await mkdir(dirname(dest), {recursive:true, mode:0o755})
    // An operator may run Relay with a restrictive umask. Nested modules must
    // remain traversable by the unprivileged process inside the bind mount.
    if (first) {
      for (let d=dirname(dest); d!==dir; d=dirname(d)) {
        await chmod(d,0o755)
        if (d===first) break
      }
    }
    await writeFile(dest,bytes,{flag:'wx', mode:0o644})
    await chmod(dest,0o444)
  }
  await chmod(dir,0o755)
}

function createArgs(name, dir, {runtime,entrypoint}) {
  const node = runtime === 'node'
  const proxies = ['HTTP_PROXY','HTTPS_PROXY','FTP_PROXY','NO_PROXY','ALL_PROXY']
  return ['create','--pull=never','--name',name,'--interactive','--no-healthcheck',
    '--network=none','--ipc=none','--user=65534:65534','--read-only',
    '--security-opt=no-new-privileges','--cap-drop=ALL','--log-driver=none',
    '--cpus=1','--memory=256m','--memory-swap=256m','--pids-limit=64',
    '--ulimit=nofile=128:128','--ulimit=core=0:0',
    '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
    '--mount','type=bind,src='+dir+',dst=/app,readonly,bind-recursive=disabled','--workdir=/app',
    ...proxies.flatMap(k=>['--env',k+'=','--env',k.toLowerCase()+'=']),
    '--entrypoint',node?'/usr/local/bin/node':'/usr/local/bin/python3',
    images[runtime],
    ...(node?[]:['-B']), '--', '/app/'+entrypoint]
}

export async function runContainer({manifest,files},input,{signal,callTool}={}) {
  const {runtime,entrypoint,timeoutMs=15000} = manifest
  if (!['node','python'].includes(runtime) || typeof entrypoint !== 'string' ||
      !files || !Object.hasOwn(files,entrypoint) || !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > 60000) throw failed()
  const permissions = manifest.permissions ?? []
  if (!Array.isArray(permissions)) throw failed()
  if (permissions.length && typeof callTool !== 'function')
    throw Object.assign(new Error('Tool access was denied.'),{code:'permission_denied',status:403})
  const deadline = performance.now()+timeoutMs
  const check = () => {
    if (signal?.aborted) throw error('execution_failed','Agent execution cancelled.')
    const ms = Math.ceil(deadline-performance.now())
    if (ms <= 0) throw timeout()
    return ms
  }
  check()
  const body = JSON.stringify(input)
  if (!body || Buffer.byteLength(body) > maxIO) throw failed()
  const name = 'relay-run-'+randomUUID()
  let dir, endpoint, creating = false, created = false
  const localDocker = (args,options) => docker(['--host',endpoint,...args],options)
  try {
    for (const root of [local, staging]) {
      try { await mkdir(root,{mode:0o700}) } catch (err) { if (err.code !== 'EEXIST') throw err }
      const info = await lstat(root)
      if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o022)) throw unavailable()
    }
    dir = await mkdtemp(join(staging,'run-'))
    if (/[",\n\r]/.test(dir)) throw unavailable()
    await unpack(dir,files,check)
    // Never stream payloads to remote daemons. Only the freshly staged tree is mounted.
    endpoint = (await docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'],{ms:check(),signal})).toString().trim()
    if (!endpoint.startsWith('unix:///') ||
        (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith('unix://'))) throw unavailable()
    check()
    // Complete creation before checking cancellation, so cleanup always has a known name.
    creating = true
    await localDocker(createArgs(name,dir,manifest),{ms: Math.min(check(),5000)})
    created = true
    const start = ['start','-a','-i',name]
    if (permissions.length) {
      const result = await runDuplex(['--host',endpoint,...start],body,{signal,ms:check(),callTool,env:dockerEnv()})
      check()
      return result
    }
    const output = await localDocker(start,{stdin:body+'\n',ms:check(),signal})
    check()
    try {
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(output))
    } catch { throw invalid() }
  } catch (err) {
    check()
    if (err.status && ['timeout','unavailable','invalid_output','execution_failed','permission_denied','tool_limit','tool_failed'].includes(err.code)) throw err
    throw unavailable()
  } finally {
    try {
      if (creating) {
        try { await localDocker(['rm','--force','--volumes',name]) }
        catch { if (created) throw unavailable() }
      }
    } finally {
      if (dir) await rm(dir,{recursive:true,force:true})
    }
  }
}
