import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const limit = 64 * 1024
const hash = value => createHash('sha256').update(value).digest()
const failure = (status, code, message) => ({ status, body: { code, message } })
const invalid = failure(400, 'invalid_request', 'Send a valid JSON run request.')
const tooLarge = failure(413, 'too_large', 'Request exceeds the size limit.')
const failed = failure(502, 'execution_failed', 'Execution failed.')
const cancelled = failure(503, 'cancelled', 'Execution was cancelled.')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function bounded(value, depth = 0) {
  if (depth > 32) return false
  if (typeof value === 'number') return Number.isFinite(value)
  if (!value || typeof value !== 'object') return true
  return Object.values(value).every(child => bounded(child, depth + 1))
}

async function readRun(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
      req.headers['content-encoding']) {
    return failure(415, 'unsupported_media_type', 'Send uncompressed application/json.')
  }
  if (Number(req.headers['content-length']) > limit) return tooLarge
  const chunks = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limit) return tooLarge
    chunks.push(chunk)
  }
  const text = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))
  const data = JSON.parse(text)
  if (!object(data) || Object.keys(data).length !== 3 ||
      typeof data.request_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(data.request_id) ||
      typeof data.digest !== 'string' || !object(data.input) || !bounded(data.input)) return invalid
  // Every colon outside a string must survive parsing as one distinct member.
  let quoted = false, members = 0
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++
    else if (text[i] === '"') quoted = !quoted
    else if (!quoted && text[i] === ':') members++
  }
  function countKeys(value) {
    if (!value || typeof value !== 'object') return
    if (!Array.isArray(value)) members -= Object.keys(value).length
    for (const child of Object.values(value)) countKeys(child)
  }
  countKeys(data)
  return members === 0 ? { data } : invalid
}

// Mount behind a TLS proxy. This process serves exactly one locally verified bundle.
export async function startCloud({bundle, token, host = '127.0.0.1', port = 0, execute, tls,
  maxRuns = 100, timeoutMs = (bundle?.manifest?.timeoutMs ?? 25_000) + 5000}) {
  if (typeof token !== 'string' || !/^[\x21-\x7e]{32,512}$/.test(token) ||
      typeof execute !== 'function' || !Number.isSafeInteger(maxRuns) || maxRuns < 1 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647 ||
      !bundle?.manifest || typeof bundle.digest !== 'string' || !bundle.digest) {
    throw new Error('Invalid cloud configuration.')
  }
  if (!tls && !['127.0.0.1','::1'].includes(host)) throw Error('A non-loopback listener requires TLS.')
  const expected = hash('Bearer ' + token)
  const { name, version, description, input, output } = bundle.manifest
  const { digest } = bundle
  const info = { name, version, digest, description, input, output, permissions:bundle.manifest.permissions }
  const runs = new Map()
  const active = new Set()
  let closing = false

  function begin(data) {
    const controller = new AbortController()
    const { promise, resolve } = Promise.withResolvers()
    const record = { promise, input: data.input, waiting: 0, cancel: null }
    runs.set(data.request_id, record)
    active.add(record)
    function finish(result) {
      clearTimeout(timer)
      record.cancel = null
      resolve(result)
    }
    record.cancel = result => {
      finish(result)
      controller.abort()
    }
    const timer = setTimeout(() => record.cancel?.(
      failure(504, 'timeout', 'Execution timed out.')), timeoutMs)

    // Keep the slot occupied until the executor exits, even if it ignores cancellation.
    void (async () => {
      try {
        const value = await execute(bundle, structuredClone(data.input), {signal:controller.signal})
        if (controller.signal.aborted) return
        const text = JSON.stringify(value)
        if (!text || Buffer.byteLength(text) > limit) return finish(failed)
        const output = JSON.parse(text)
        if (!object(output) || !bounded(output)) return finish(failed)
        finish({ status:200, body:{run_id:randomUUID(), digest, output} })
      } catch (error) {
        const errors=new Map([
          ['invalid_input',failure(422,'invalid_input','Input does not match the agent schema.')],
          ['permission_denied',failure(403,'permission_denied','Tool permission denied.')],
          ['tool_limit',failure(429,'tool_limit','Tool allowance exhausted.')],
          ['timeout',failure(504,'timeout','Execution timed out.')]
        ])
        finish(errors.get(error?.code)??failed)
      } finally {
        active.delete(record)
      }
    })()
    return record
  }

  async function route(req, res) {
    if (req.method === 'GET' && req.url === '/health') return { status:200, body:{ok:true} }
    if (req.headersDistinct.authorization?.length !== 1 ||
        !timingSafeEqual(hash(req.headers.authorization ?? ''), expected)) {
      return failure(401, 'unauthorized', 'Bearer token required.')
    }
    if (req.method === 'GET' && req.url === '/v1/agent') return { status:200, body:info }
    if (req.method !== 'POST' || req.url !== '/v1/runs') return failure(404, 'not_found', 'Unknown endpoint.')
    const request = await readRun(req)
    if (!request.data) return request
    const { data } = request
    if (res.destroyed || closing) return cancelled
    if (data.digest !== digest) return failure(409, 'digest_mismatch', 'Agent digest differs.')
    let record = runs.get(data.request_id)
    if (record) {
      if (!isDeepStrictEqual(data.input, record.input)) {
        return failure(409, 'conflict', 'Request ID already used for a different input.')
      }
    } else {
      if (runs.size >= maxRuns) return failure(429, 'quota_exceeded', 'Run limit reached.')
      if (active.size >= 4) return failure(429, 'busy', 'All execution slots are occupied.')
      record = begin(data)
    }
    record.waiting++
    const disconnect = () => {
      if (--record.waiting === 0) record.cancel?.(cancelled)
    }
    res.once('close', disconnect)
    return record.promise
  }

  const listen = tls ? createSecureServer : createServer
  const server = listen({
    ...(tls && {key:tls.key,cert:tls.cert,minVersion:'TLSv1.2'}),
    headersTimeout:5000, requestTimeout:10000, connectionsCheckingInterval:1000,
    keepAliveTimeout:3000, maxHeaderSize:8192
  }, async (req, res) => {
    let result
    try { result = await route(req,res) } catch { result = invalid }
    if (res.destroyed) return
    res.setHeader('content-type','application/json; charset=utf-8')
    res.setHeader('cache-control','no-store')
    res.setHeader('x-content-type-options','nosniff')
    if (!req.readableEnded) res.setHeader('connection','close')
    res.statusCode = result.status
    res.end(JSON.stringify(result.body))
  })
  server.maxConnections = 64
  await new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(port,host,resolve)
  })
  return {
    origin: (tls?'https://':'http://') + (host.includes(':') ? '['+host+']' : host) + ':' + server.address().port,
    async close() {
      closing = true
      for (const record of active) record.cancel?.(cancelled)
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      })
    }
  }
}
