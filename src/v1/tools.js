import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import https from 'node:https'

const limit = 48 * 1024
const messages = {
  invalid_tool: 'Check the host tool configuration.',
  invalid_input: 'Supply a JSON object within the tool input limit.',
  tool_failed: 'Host tool execution failed.',
  timeout: 'Host tool deadline exceeded.',
  cancelled: 'Host tool execution cancelled.'
}
function fail(code) {
  throw Object.assign(new Error(messages[code]), {code})
}
function record(value) {
  return value !== null && typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
}
function fields(spec, required, optional = []) {
  if (!required.every(key => Object.hasOwn(spec,key)) ||
      Reflect.ownKeys(spec).some(key => !required.includes(key) && !optional.includes(key))) {
    fail('invalid_tool')
  }
}
function validate(value, secret, depth = 0) {
  if (depth > 48) fail('tool_failed')
  if (value === null || typeof value === 'boolean') return
  if (typeof value === 'string' && (!secret || !value.includes(secret))) return
  if (Number.isFinite(value)) return
  if (!record(value) && !Array.isArray(value)) fail('tool_failed')
  for (const [key,child] of Object.entries(value)) {
    if (secret && key.includes(secret)) fail('tool_failed')
    validate(child,secret,depth+1)
  }
}
function parse(bytes, secret) {
  const value = JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes))
  validate(value,secret)
  return value
}

function localFile(baseDir,path) {
  if (typeof baseDir !== 'string' || !baseDir || typeof path !== 'string' ||
      !path.endsWith('.json') || /[\\:\0]/.test(path)) fail('invalid_tool')
  const parts = path.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) fail('invalid_tool')
  const root = resolve(baseDir)
  const file = join(root,...parts)
  return async (_,signal) => {
    // The operator controls this directory. Reject links at every component.
    let dir = root
    for (const part of parts) {
      signal.throwIfAborted()
      if (!(await lstat(dir)).isDirectory()) fail('tool_failed')
      dir = join(dir,part)
    }
    if (!(await lstat(file)).isFile()) fail('tool_failed')
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > limit) fail('tool_failed')
      const bytes = Buffer.alloc(limit + 1)
      let n = 0
      while (n <= limit) {
        signal.throwIfAborted()
        const {bytesRead} = await handle.read(bytes,n,bytes.length-n)
        if (!bytesRead) return parse(bytes.subarray(0,n))
        n += bytesRead
      }
      fail('tool_failed')
    } finally { await handle.close() }
  }
}

function endpoint(spec,env) {
  const {url,tokenEnv} = spec
  if (typeof url !== 'string' || !/^https:\/\/[^/?#]+/i.test(url) || /[\s\\#]/.test(url) ||
      /^https:\/\/[^/?]*@/i.test(url) || !URL.canParse(url)) fail('invalid_tool')
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.username || target.password) fail('invalid_tool')
  let secret
  if (Object.hasOwn(spec,'tokenEnv')) {
    if (typeof tokenEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv) ||
        !Object.hasOwn(env,tokenEnv)) fail('invalid_tool')
    secret = env[tokenEnv]
    if (typeof secret !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(secret)) fail('invalid_tool')
  }
  return (payload,signal) => new Promise((resolve,reject) => {
    // Direct HTTPS has no redirect following or ambient proxy agent.
    const headers = {'content-type':'application/json', accept:'application/json'}
    if (secret) headers.authorization = 'Bearer ' + secret
    const request = https.request(target,{method:'POST',headers,agent:false,signal,rejectUnauthorized:true},res => {
      const chunks = []
      let size = 0
      res.on('error',reject)
      if (res.statusCode < 200 || res.statusCode >= 300 ||
          !/^application\/(?:[\w.+-]+\+)?json(?:;|$)/i.test(res.headers['content-type'] ?? '') ||
          Number(res.headers['content-length']) > limit) {
        res.destroy()
        reject()
        return
      }
      res.on('data',chunk => {
        size += chunk.length
        if (size > limit) {
          res.destroy()
          reject()
        } else chunks.push(chunk)
      })
      res.on('end',() => {
        try { resolve(parse(Buffer.concat(chunks),secret)) } catch { reject() }
      })
    })
    request.on('error',reject)
    request.end(payload)
  })
}

export function bindTool(spec,{baseDir,env=process.env,model}={}) {
  if (!record(spec)) fail('invalid_tool')
  const {type} = spec
  let run
  if (type === 'json') {
    fields(spec,['type','path'])
    run = localFile(baseDir,spec.path)
  } else if (type === 'https') {
    fields(spec,['type','url'],['tokenEnv'])
    run = endpoint(spec,env)
  } else if (type === 'model') {
    fields(spec,['type','instructions'])
    const {instructions} = spec
    if (typeof model !== 'function' || typeof instructions !== 'string' ||
        !instructions.trim() || Buffer.byteLength(instructions) > limit) fail('invalid_tool')
    run = async (payload,signal) => {
      const output_schema = {type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}
      const result = await model({instructions,input:JSON.parse(payload),output_schema},{signal})
      if (!record(result) || typeof result.text !== 'string' || Object.keys(result).length !== 1 ||
          Buffer.byteLength(JSON.stringify(result)) > limit) fail('tool_failed')
      return {text:result.text}
    }
  } else fail('invalid_tool')

  return async (args,{signal}={}) => {
    let payload
    try {
      if (!record(args) || (type === 'json' && Reflect.ownKeys(args).length)) fail('invalid_input')
      validate(args)
      payload = JSON.stringify(args)
      if (Buffer.byteLength(payload) > limit) fail('invalid_input')
    } catch { fail('invalid_input') }
    const deadline = AbortSignal.timeout(15_000)
    const combined = signal ? AbortSignal.any([signal,deadline]) : deadline
    let abort
    try {
      combined.throwIfAborted()
      const stopped = new Promise((_,reject) => {
        abort = () => reject()
        combined.addEventListener('abort',abort,{once:true})
      })
      return await Promise.race([run(payload,combined),stopped])
    } catch {
      if (combined.aborted) fail(signal?.aborted ? 'cancelled' : 'timeout')
      fail('tool_failed')
    } finally {
      if (abort) combined.removeEventListener('abort',abort)
    }
  }
}
