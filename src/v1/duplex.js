import { spawn } from 'node:child_process'

const frameLimit = 64 * 1024
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const errors = new Map([
  ['permission_denied', [403, 'Tool access was denied.']],
  ['tool_limit', [429, 'Tool call limit exceeded.']],
  ['tool_failed', [502, 'Tool execution failed.']],
  ['timeout', [504, 'Agent execution timed out.']],
  ['invalid_output', [502, 'Invalid agent message.']],
  ['execution_failed', [502, 'Agent execution failed.']]
])

function failure(code) {
  const [status, message] = errors.get(code)
  return Object.assign(new Error(message), {status,code})
}

// Keep the tool handler in the host, with no tool credentials or network in Docker.
// A process may send one request at a time and must exit cleanly after its result.
export function runDuplex(args, body, {signal, ms, callTool, env}) {
  if (typeof callTool !== 'function') throw failure('permission_denied')
  if (signal?.aborted) throw failure('execution_failed')
  return new Promise((resolve,reject) => {
    const child = spawn('docker',args,{stdio:'pipe',env})
    const controller = new AbortController()
    const timer = setTimeout(() => finish('timeout'), ms)
    const cancel = () => finish('execution_failed')
    signal?.addEventListener('abort',cancel,{once:true})

    let stopped = false
    let pending = false
    let calls = 0
    let stderrBytes = 0
    let output
    // One fixed allocation even for agents writing a byte at a time.
    const buffer = Buffer.alloc(frameLimit)
    let size = 0

    function finish(code) {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      if (!code) return resolve(output)
      controller.abort()
      child.kill('SIGKILL')
      reject(failure(code))
    }

    async function request({id,name,args}) {
      pending = true
      let result
      try {
        result = await callTool(name,args,{signal:controller.signal})
      } catch (err) {
        return finish(['permission_denied','tool_limit'].includes(err?.code) ? err.code : 'tool_failed')
      }
      if (stopped) return
      const json = JSON.stringify(result)
      if (json === undefined) return finish('tool_failed')
      const response = '{"id":' + id + ',"ok":true,"result":' + json + '}'
      if (Buffer.byteLength(response) > frameLimit) return finish('tool_limit')
      child.stdin.write(response+'\n')
      pending = false
    }

    function receive(chunk) {
      if (stopped) return
      if (pending || output !== undefined) return finish('invalid_output')
      const newline = chunk.indexOf(10)
      const length = newline < 0 ? chunk.length : newline
      if (size+length > frameLimit || (newline >= 0 && newline !== chunk.length-1))
        return finish('invalid_output')
      chunk.copy(buffer,size,0,length)
      size += length
      if (newline < 0) return
      let msg
      try {
        msg = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size)))
      } catch { return finish('invalid_output') }
      size = 0
      if (!object(msg)) return finish('invalid_output')
      const fields = Object.keys(msg).length
      if (msg.type === 'result' && fields === 2 && object(msg.output)) {
        output = msg.output
        child.stdin.end()
        return
      }
      if (msg.type !== 'tool' || fields !== 4 || msg.id !== calls+1 ||
          typeof msg.name !== 'string' || !msg.name.trim() || !object(msg.args))
        return finish('invalid_output')
      if (++calls > 32) return finish('tool_limit')
      request(msg).catch(()=>finish('tool_failed'))
    }

    for (const emitter of [child,child.stdin,child.stdout,child.stderr])
      emitter.on('error',cancel)
    child.stderr.on('data',chunk=>{
      stderrBytes += chunk.length
      if (stderrBytes > frameLimit) finish('invalid_output')
    })
    child.stdout.on('data',receive)
    child.stdout.on('end',()=>{ if (pending) finish('execution_failed') })
    child.on('close',code=>{
      if (code !== 0) return finish('execution_failed')
      finish(output === undefined || pending || size ? 'invalid_output' : null)
    })
    child.stdin.write(body+'\n')
  })
}
