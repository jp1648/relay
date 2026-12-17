import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {createHmac,randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {createAuth} from './auth.js'
import {createStore} from './store.js'
import {examples} from '../examples.js'

const html = await readFile(new URL('./index.html',import.meta.url),'utf8')
const token = () => randomBytes(24).toString('base64url')
function reject(status,code,message) {
  throw Object.assign(new Error(message),{status,code})
}
const invalid = () => reject(400,'invalid_request','Send one valid JSON object up to 32 KiB.')
async function bodyOf(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) invalid()
  const chunks=[]
  let n=0
  for await (const chunk of req) {
    n+=chunk.length
    if(n>32768) invalid()
    chunks.push(chunk)
  }
  let body
  try { body=JSON.parse(Buffer.concat(chunks).toString()) } catch { invalid() }
  if(!body || typeof body!=='object' || Array.isArray(body)) invalid()
  const todo=[[body,0]]
  while(todo.length) {
    const [value,depth]=todo.pop()
    if(depth>10) invalid()
    for(const [k,v] of Object.entries(value)) {
      if(['__proto__','prototype','constructor'].includes(k)) invalid()
      if(v && typeof v==='object') todo.push([v,depth+1])
    }
  }
  return body
}

export async function startPilot({file,port=0,publicOrigin,invite,execute,limit,globalLimit,model='Apple Intelligence'}) {
  const secure=Boolean(publicOrigin)
  if(secure && (!invite || invite.length<16 || !publicOrigin.startsWith('https://') || new URL(publicOrigin).origin!==publicOrigin))
    throw Error('HTTPS origin and strong invitation required for the public pilot')
  let authWorkers=0
  const secret=token()
  const csrf=cookie=>createHmac('sha256',secret).update(cookie).digest('base64url')
  let origin,db,auth,store
  const http=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Robots-Tag','noindex, nofollow')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    const nonce=token()
    res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`)
    const send=(status,data)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    }
    try {
      if(!store || req.headers.host!==new URL(origin).host ||
        (secure && req.headers['x-forwarded-proto']?.split(',').at(-1).trim()!=='https') ||
        (req.headers.origin && req.headers.origin!==origin)) reject(403,'forbidden','Invalid origin.')
      const path=req.url
      const get=req.method==='GET'
      if(get && (['/','/new','/login','/signup','/dashboard'].includes(path) || /^\/s\/[\w-]{12,128}$/.test(path))) {
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
        return res.end(html.replace('<style>',`<style nonce="${nonce}">`).replace('<script type="module">',`<script type="module" nonce="${nonce}">`))
      }
      if(get && path==='/health') return send(200,{ok:db.prepare('SELECT 1 AS ok').get().ok===1})
      const ui=path.startsWith('/ui/')
      if(!ui && !path.startsWith('/v1/')) reject(404,'unavailable','Unavailable.')
      const cookie=req.headers.cookie||''
      const actor=ui ? auth.session(cookie) : auth.bearer(/^Bearer ([^ ]+)$/i.exec(req.headers.authorization||'')?.[1] || '')
      if(ui && get && path==='/ui/config') return send(200,{model,csrf:csrf(cookie),examples,inviteRequired:Boolean(invite),user:actor?{username:actor.username}:null})
      if(get && path==='/ui/dashboard' && actor) return send(200,{...store.dashboard(actor),keyStatus:auth.keyStatus(actor)})
      if(get && path.split('?')[0]==='/v1/agents') {
        const params=new URL(path,origin).searchParams
        const query=Object.fromEntries(params)
        for(const k of ['limit','offset']) if(params.has(k)) query[k]=Number(params.get(k))
        return send(200,store.search(actor,query))
      }
      if(get && !actor) reject(401,'unauthenticated','Sign in to continue.')
      if(req.method!=='POST') reject(405,'method','POST required.')
      if(ui && (req.headers.origin!==origin || req.headers['x-relay-csrf']!==csrf(cookie)))
        reject(403,'csrf','Your session changed. Reload the page.')
      const body=await bodyOf(req)
      if(path==='/ui/signup' || path==='/ui/login') {
        const ip=secure ? req.headers['cf-connecting-ip'] || 'proxy' : 'loopback'
        if (authWorkers>=4) reject(429,'busy','Please retry in a moment.')
        let result
        authWorkers++
        try { result=await auth[path.slice(4)](body,ip) } finally { authWorkers-- }
        res.setHeader('Set-Cookie',result.cookie)
        return send(200,{ok:true})
      }
      if(path==='/ui/logout') {
        res.setHeader('Set-Cookie',auth.logout(cookie))
        return send(200,{ok:true})
      }
      const route=path.slice(4)
      if(route==='search') return send(200,store.search(actor,body))
      if(route==='resolve') return send(200,await store.inspect_agent(actor,body))
      if(!actor) reject(401,'unauthenticated','Sign in or supply a valid API key.')
      if(path==='/ui/key') return send(200,auth.key(actor,body))
      if(path==='/ui/manage') return send(200,await store.manage(actor,body))
      if(route==='deployments') return send(201,await store.deploy_agent(actor,body))
      if(route==='runs') return send(200,await store.run_agent(actor,body))
      reject(404,'unavailable','Unavailable.')
    } catch(err) {
      if([400,401,403,404,405,409,413,422,429,502,503,504].includes(err.status) && typeof err.code==='string')
        return send(err.status,{code:err.code,message:err.message,path:err.path})
      console.error('Relay request failed',err.name,err.code||'internal')
      send(500,{code:'internal_error',message:'The request failed. Retry with the same request ID.'})
    }
  })
  http.listen(port,'127.0.0.1')
  await once(http,'listening')
  origin=publicOrigin || 'http://127.0.0.1:'+http.address().port
  const close=async()=>{
    await new Promise(resolve=>http.close(resolve))
    db?.close()
  }
  try {
    db=new DatabaseSync(file)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL')
    auth=createAuth({db,invite,secure})
    store=createStore({db,origin,execute,limit,globalLimit})
    return {origin,close}
  } catch(err) {
    await close()
    throw err
  }
}
