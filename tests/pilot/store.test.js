import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createStore} from '../../src/pilot/store.js'
import {fixtureExecute} from '../../src/runtime/index.js'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import fixture from '../../swarm/handoff.json' with {type:'json'}

const {deploy,run} = fixture
const origin = 'http://127.0.0.1:8070'
const actor = username => ({id:username+'-id',username,scopes:['deploy','publish','use'],active:()=>true})
const maya = actor('maya')
const sam = actor('sam')

function setup(t,options={},file=':memory:') {
  const db = new DatabaseSync(file)
  t.after(() => { if (db.isOpen) db.close() })
  const state = {calls:0,adapter:fixtureExecute}
  const execute = async input => { state.calls++; return state.adapter(input) }
  return {db,state,...createStore({db,origin,execute,...options})}
}

test('private default, owner controls, rotation and cross-owner privacy', async t => {
  const s = setup(t)
  const {id,url} = await s.deploy_agent(maya,{...deploy,visibility:undefined})
  assert.equal(s.inspect_agent(maya,{url}).visibility,'private')
  assert.throws(()=>s.inspect_agent(null,{url}),{status:404})
  assert.throws(()=>s.manage(sam,{id,action:'resume'}),{status:404})
  await assert.rejects(s.run_agent(sam,{...run,url}),{status:404})
  const link = s.manage(maya,{id,action:'unlisted'})
  const preview = s.inspect_agent(null,link)
  assert.equal(preview.owner,'maya')
  assert.equal(preview.instructions,undefined)
  s.manage(maya,{id,action:'pause'})
  await assert.rejects(s.run_agent(sam,{...run,url:link.url}),{status:409})
  s.manage(maya,{id,action:'resume'})
  const active = s.manage(maya,{id,action:'rotate'})
  assert.throws(()=>s.inspect_agent(null,link),{status:404})
  const result = await s.run_agent(sam,{...run,url:active.url})
  const owner = s.dashboard(maya)
  assert.equal(owner.agents[0].runs,1)
  assert.equal(owner.history[0].own,false)
  assert.equal(owner.history[0].output,undefined)
  assert.ok(!JSON.stringify(owner).includes(run.input.changes[0]))
  assert.deepEqual(s.dashboard(sam).history[0].output,result.output)
  assert.deepEqual(s.dashboard(actor('other')).history,[])
  s.manage(maya,{id,action:'private'})
  assert.throws(()=>s.inspect_agent(null,active),{status:404})
  await assert.rejects(s.run_agent(sam,{...run,url:active.url}),{status:404})
})

test('invalid data, missing scopes and inactive credentials never dispatch', async t => {
  const s = setup(t)
  await assert.rejects(s.deploy_agent({...sam,scopes:['use']},deploy),{status:403})
  await assert.rejects(s.deploy_agent({...sam,active:()=>false},deploy),{status:401})
  await assert.rejects(s.deploy_agent(maya,{...deploy,example:{}}),{status:422})
  const {url} = await s.deploy_agent(maya,deploy)
  await assert.rejects(s.run_agent(sam,{...run,url,input:{}}),{path:'/changes'})
  await assert.rejects(s.run_agent(null,{...run,url}),{status:401})
  let checks = 0
  await assert.rejects(s.run_agent({...sam,active:()=>++checks===1},{...run,url}),{status:401})
  assert.equal(s.state.calls,1)
  assert.equal(s.dashboard(sam).usage.used,0)
})

test('duplicate concurrency, per-account and global admission include deployment samples', async t => {
  const s = setup(t,{limit:1,globalLimit:3})
  const deployments = await Promise.all(Array.from({length:20},()=>s.deploy_agent(maya,deploy)))
  const body = {...run,url:deployments[0].url}
  const results = await Promise.all(Array.from({length:20},()=>s.run_agent(sam,body)))
  assert.equal(new Set(results.map(r=>r.run_id)).size,1)
  await assert.rejects(s.run_agent(sam,{...body,input:deploy.example}),{status:409})
  await assert.rejects(s.run_agent(maya,body),{code:'quota_exceeded'})
  const race = await Promise.allSettled(['a','b'].map(name=>s.run_agent(actor(name),body)))
  assert.deepEqual(race.map(r=>r.status),['fulfilled','rejected'])
  assert.equal(race[1].reason.code,'quota_exceeded')
  assert.equal(s.state.calls,3)
  assert.equal(s.dashboard(sam).usage.used,1)
})

test('full slots reject new requests without queueing or consuming additional allowance', async t => {
  const s = setup(t)
  const {url} = await s.deploy_agent(maya,deploy)
  const gate = Promise.withResolvers()
  s.state.adapter = () => gate.promise
  const work = ['a','b'].map(request_id=>s.run_agent(sam,{...run,url,request_id}))
  await assert.rejects(s.run_agent(sam,{...run,url}),{code:'busy'})
  assert.equal(s.dashboard(sam).usage.used,2)
  gate.resolve({summary:'ok'})
  await Promise.all(work)
})

test('failed samples consume quota, leave no deployment and retain failure metadata', async t => {
  const s = setup(t)
  s.state.adapter = () => ({summary:42})
  await assert.rejects(s.deploy_agent(maya,deploy),{status:502})
  await assert.rejects(s.deploy_agent(maya,deploy),{status:409})
  const dashboard = s.dashboard(maya)
  assert.equal(dashboard.agents.length,0)
  assert.equal(dashboard.usage.used,1)
  assert.equal(dashboard.history[0].status,'failed')
  assert.equal(s.state.calls,1)
})

test('restart replays completed requests, expires outputs and marks interrupted operations', async t => {
  const dir = mkdtempSync(join(tmpdir(),'pilot-store-'))
  const file = join(dir,'data.sqlite')
  const first = setup(t,{},file)
  const {url} = await first.deploy_agent(maya,deploy)
  const body = {...run,url}
  const result = await first.run_agent(sam,body)
  first.db.close()
  const next = setup(t,{},file)
  assert.deepEqual(await next.run_agent(sam,body),result)
  next.db.exec("UPDATE operations SET finished=0 WHERE kind='run'")
  assert.equal(next.dashboard(sam).history[0].output,undefined)
  await assert.rejects(next.run_agent(sam,body),{status:409})
  assert.equal(next.state.calls,0)
  next.db.exec("UPDATE operations SET status='running',finished=NULL WHERE kind='run'")
  next.db.close()
  const last = setup(t,{},file)
  assert.equal(last.dashboard(sam).history[0].status,'interrupted')
  await assert.rejects(last.run_agent(sam,body),{status:409})
  assert.equal(last.state.calls,0)
  last.db.close()
  rmSync(dir,{recursive:true})
})
