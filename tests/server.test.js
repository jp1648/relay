import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sandbox} from '../scripts/sandbox.js'
import fixture from '../swarm/handoff.json' with {type:'json'}

test('loopback server rejects malformed bodies, cross-origin requests and unknown routes',()=>sandbox(async ({origin})=>{
  const send = (body,extras={})=>fetch(origin+'/v1/resolve',{method:'POST',headers:{'content-type':'application/json',...extras},body})
  for(const body of ['[', 'null','[]','x'.repeat(70000)]) {
    assert.equal((await send(body)).status,422)
  }
  assert.equal((await send('{}',{origin:'https://agents.example'})).status,403)
  assert.equal((await fetch(origin+'/s/missing')).status,404)
  assert.equal((await fetch(origin+'/private')).status,404)
}))

test('share link serves a read-only HTML preview',()=>sandbox(async ({origin,publisher})=>{
  const result = await fetch(origin+'/v1/deployments',{method:'POST',headers:{
    'content-type':'application/json',authorization:'Bearer '+publisher
  },body:JSON.stringify(fixture.deploy)})
  const {url} = await result.json()
  const page = await fetch(url)
  assert.equal(page.status,200)
  assert.equal(page.headers.get('referrer-policy'),'no-referrer')
  assert.match(await page.text(),/\/v1\/resolve/)
}))

test('browser workspace requires same origin and CSRF, keeps API roles separate',()=>sandbox(async ({origin,publisher,recipient})=>{
  const config = await (await fetch(origin+'/ui/config')).json()
  assert.ok(config.csrf)
  assert.equal(config.examples.length,5)
  assert.ok(!JSON.stringify(config).includes(publisher) && !JSON.stringify(config).includes(recipient))
  const post = (route,body,headers={})=>fetch(origin+route,{method:'POST',headers:{
    origin,'x-relay-csrf':config.csrf,'content-type':'application/json',...headers
  },body:JSON.stringify(body)})
  const deploy = '/ui/deployments'
  assert.equal((await post(deploy,fixture.deploy,{origin:'https://example.org'})).status,403)
  assert.equal((await post(deploy,fixture.deploy,{'x-relay-csrf':''})).status,403)
  assert.equal((await post('/v1/deployments',fixture.deploy)).status,401)
  const {url} = await (await post(deploy,fixture.deploy)).json()
  const info = await (await post('/ui/resolve',{url})).json()
  assert.equal(info.owner,'maya')
  const run = await post('/ui/runs',{...fixture.run,url})
  assert.equal((await run.json()).status,'succeeded')
},{model:'test'}))
