import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {createRuntime, fixtureExecute} from './runtime/index.js'

import {randomUUID} from 'node:crypto'
import {examples} from './examples.js'

const routes = new Map([
  ['/v1/deployments', ['deploy_agent', 201]],
  ['/v1/resolve', ['inspect_agent', 200]],
  ['/v1/runs', ['run_agent', 200]]
])

function invalid(message) {
  return Object.assign(new Error(message), {status:422, code:'invalid_input', path:''})
}

async function jsonBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw invalid('Send application/json.')
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 65536) throw invalid('Limit request to 64 KiB.')
    chunks.push(chunk)
  }
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString()) }
  catch { throw invalid('Send valid JSON.') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Send a JSON object.')
  return body
}

export async function startServer({dataDir, publisher, recipient, port=0, execute=fixtureExecute, model=null}) {
  if (!publisher || !recipient || publisher === recipient) throw Error('Two distinct credentials required')
  const csrf = randomUUID()
  const accounts = new Map([
    ['Bearer ' + publisher, {id:'maya', scopes:['deploy','publish']}],
    ['Bearer ' + recipient, {id:'sam', scopes:['use']}]
  ])
  let origin, runtime
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    function send(status,body) {
      res.writeHead(status, {'Content-Type':'application/json'})
      res.end(JSON.stringify(body))
    }
    try {
      if (!runtime || 'http://' + req.headers.host !== origin ||
          (req.headers.origin && req.headers.origin !== origin)) {
        return send(403,{code:'forbidden', message:'Use the local origin.'})
      }
      const ui = model && req.url.startsWith('/ui/')
      if (ui && req.method === 'GET' && req.url === '/ui/config') {
        return send(200,{model,csrf,examples})
      }
      const link = /^\/s\/[\w-]+$/.test(req.url)
      if (req.method === 'GET' && (link || (model && req.url === '/'))) {
        if (link) await runtime.inspect_agent(null,{url:origin + req.url})
        const page = await readFile(new URL(model ? './web/index.html' : './client/preview.html',import.meta.url))
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
        return res.end(page)
      }
      if (ui && (req.headers.origin !== origin || req.headers['x-relay-csrf'] !== csrf)) {
        return send(403,{code:'forbidden',message:'Reload this local page and retry.'})
      }
      const route = routes.get(ui ? '/v1/' + req.url.slice(4) : req.url)
      if (req.method !== 'POST' || !route) return send(404,{code:'unavailable',message:'Unavailable.'})
      const [method,status] = route
      // Only the local interactive workbench combines both test roles.
      const auth = ui ? 'Bearer ' + (method === 'deploy_agent' ? publisher : recipient) : req.headers.authorization
      const actor = accounts.get(auth) ?? null
      if (!actor && method !== 'inspect_agent') {
        return send(401,{code:'unauthenticated',message:'Provide a valid bearer token.'})
      }
      send(status,await runtime[method](actor,await jsonBody(req)))
    } catch (err) {
      if ([401,403,404,409,422,429,502,503,504].includes(err.status) && err.code) {
        return send(err.status,{code:err.code,message:err.message,path:err.path})
      }
      send(500,{code:'internal_error',message:'Request failed.'})
    }
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  const close = () => new Promise(resolve => server.close(resolve))
  try {
    runtime = await createRuntime({origin,dataDir,execute})
    return {origin,close}
  } catch (error) {
    await close()
    throw error
  }
}
