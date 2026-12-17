import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {startPilot} from '../../src/pilot/server.js'
import {fixtureExecute} from '../../src/runtime/index.js'
import fixture from '../../swarm/handoff.json' with {type:'json'}

const invite=randomUUID()
test('published workspace refuses startup without an invitation',async()=>{
  await assert.rejects(startPilot({file:':memory:',publicOrigin:'https://pilot.example',execute:fixtureExecute}),/invitation/)
})
test('isolated pilot, two accounts, anonymous preview, access changes, revocation, logout',async t=>{
  const {origin,close}=await startPilot({file:':memory:',invite,execute:fixtureExecute,limit:3})
  t.after(close)
  function client(){
    let cookie='',csrf=''
    async function call(path,body,status=200,extra={}) {
      const response=await fetch(origin+path,{
        method:body?'POST':'GET',headers:{origin,cookie,'content-type':'application/json','x-relay-csrf':csrf,...extra},
        body:body?JSON.stringify(body):undefined})
      const data=await response.json()
      assert.equal(response.status,status,path+' '+(data.code||''))
      if(response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0]
      if(data.csrf) csrf=data.csrf
      return data
    }
    return call
  }
  const [maya,sam,guest]=[client(),client(),client()]
  const config='/ui/config',dash='/ui/dashboard',signup='/ui/signup',deploy='/ui/deployments'
  const password=randomUUID()
  for(const [call,username] of [[maya,'Maya'],[sam,'Sam']]){
    assert.equal((await call(config)).user,null)
    await call(signup,{username,password},403)
    await call(signup,{username,password,invite})
    assert.equal((await call(config)).user.username,username)
  }
  await guest(config)
  await guest(dash,null,401)
  await maya(deploy,fixture.deploy,403,{'x-relay-csrf':'wrong'})
  await maya(deploy,fixture.deploy,403,{origin:'https://example.org'})
  const a=await maya(deploy,{...fixture.deploy,visibility:'private'},201)
  await sam('/ui/resolve',{url:a.url},404)
  await guest('/ui/resolve',{url:a.url},404)
  await sam('/ui/manage',{id:a.id,action:'unlisted'},404)
  const {url}=await maya('/ui/manage',{id:a.id,action:'unlisted'})
  assert.notEqual(url,a.url)
  const inspect=await guest('/ui/resolve',{url})
  assert.ok(!('instructions' in inspect))
  const run={...fixture.run,url}
  await guest('/ui/runs',run,401)
  const {key}=await sam('/ui/key',{action:'create',scope:'use'})
  const headers={authorization:'Bearer '+key}
  await sam('/v1/deployments',fixture.deploy,403,headers)
  const result=await sam('/v1/runs',run,200,headers)
  assert.deepEqual(result,await sam('/ui/runs',run))
  const report=await maya(dash)
  assert.equal(report.agents[0].runs,1)
  assert.ok(!JSON.stringify(report).includes('dark mode'))
  assert.equal((await sam(dash)).agents.length,0)
  assert.equal((await sam(dash)).usage.used,1)
  await sam('/ui/key',{action:'revoke'})
  await sam('/v1/runs',run,401,headers)
  await maya('/ui/manage',{id:a.id,action:'pause'})
  await sam('/ui/runs',{...run,request_id:'new'},409)
  await maya('/ui/manage',{id:a.id,action:'rotate'})
  await guest('/ui/resolve',{url},404)
  await sam('/ui/logout',{})
  await sam(dash,null,401)
  await sam(config)
  await sam('/ui/login',{username:'Sam',password})
  assert.equal((await sam(dash)).history.length,1)
})

test('HTTP directory matches public metadata, honours owner access and ignores private deployments',async t=>{
  const {origin,close}=await startPilot({file:':memory:',execute:fixtureExecute})
  t.after(close)
  const headers={origin,'content-type':'application/json'}
  const refresh=async()=>{headers['x-relay-csrf']=(await (await fetch(origin+'/ui/config',{headers})).json()).csrf}
  await refresh()
  const post=(route,body)=>fetch(origin+'/ui/'+route,{method:'POST',headers,body:JSON.stringify(body)})
  const signup=await post('signup',{username:'TestOwner',password:randomUUID()})
  headers.cookie=signup.headers.get('set-cookie').split(';')[0]
  await refresh()
  const create=async(name,visibility,description)=> (await post('deployments',{
    ...fixture.deploy,name,visibility,description,slug:randomUUID(),request_id:randomUUID()
  })).json()
  const a=await create('Invoice helper','public','Review bills')
  await create('Receipt helper','public','Review invoice')
  await create('Invoices','private','Review drafts')
  const query=origin+'/v1/agents?q=inv&limit=1'
  const result=await (await fetch(query)).json()
  assert.equal(result.agents[0].id,a.id)
  assert.equal(result.hasMore,true)
  assert.equal((await fetch(origin+'/v1/agents?scope=mine')).status,401)
  assert.equal((await fetch(origin+'/v1/agents?offset=oops')).status,422)
  assert.equal((await (await post('search',{q:'inv',scope:'mine'})).json()).agents.length,3)
  await post('manage',{id:a.id,action:'unlisted'})
  assert.equal((await (await fetch(query)).json()).hasMore,false)
})
