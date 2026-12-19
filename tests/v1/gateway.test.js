import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, link, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { configureGateway } from '../../src/v1/gateway.js'

const digest = 'a'.repeat(64)
const name = 'feed.read'
const bundle = {digest, manifest:{permissions:[
  {name, reason:'Read feed', maxCalls:2},
  {name:'feed.other', reason:'Optional second feed', maxCalls:1}
]}}
const grant = {mode:'allow', maxCalls:1, tool:{type:'model',instructions:'Private job instructions'}}
const policy = {digest,grants:{[name]:grant}}
const bad = {code:'invalid_policy'}
const denied = {code:'permission_denied'}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),'relay-gateway-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path = join(dir,'policy.json')
  const write = data => writeFile(path,JSON.stringify(data),{mode:0o600})
  const setGrant = changes => write({digest,grants:{[name]:{...grant,...changes}}})
  await write(policy)
  const events = [], calls = []
  const model = async ({input}) => {
    calls.push(input)
    return {text:'Private output'}
  }
  const configure = (opts={}) => configureGateway(bundle,path,{audit:e=>events.push(e),model,...opts})
  return {path,write,setGrant,configure,calls,events}
}

test('gateway requires an explicit policy pinned to the exact package digest',async t=>{
  const s = await setup(t)
  await assert.rejects(configureGateway(bundle,null),bad)
  await assert.rejects(configureGateway({...bundle,manifest:{}},s.path),bad)
  for (const p of [
    null, {}, {...policy,digest:'b'.repeat(64)}, {...policy,digest:undefined},
    {...policy,extra:true}, {digest,grants:[]}, {digest,grants:{unknown:grant}}
  ]) {
    await s.write(p)
    await assert.rejects(s.configure(),bad)
  }
  for (const options of [
    {maxCalls:0},{maxCalls:3},{maxCalls:1.5},{maxCalls:'1'},
    {mode:'prompt'},{mode:'always'},{extra:true},{tool:{type:'unknown'}},
    {input:{type:'object',additionalProperties:true,properties:{}}}
  ]) {
    await s.setGrant(options)
    await assert.rejects(s.configure(),bad)
  }
  assert.equal(s.calls.length,0)
})

test('reject malformed, oversize, writable, linked or missing policy files',async t=>{
  const s = await setup(t)
  const alias = s.path+'.alias'
  await symlink(s.path,alias)
  await assert.rejects(configureGateway(bundle,alias,{model:async()=>({text:'ok'})}),bad)
  await link(s.path,s.path+'.copy')
  await assert.rejects(s.configure(),bad)
  await unlink(s.path+'.copy')
  await chmod(s.path,0o622)
  await assert.rejects(s.configure(),bad)
  await chmod(s.path,0o600)
  await writeFile(s.path,JSON.stringify(policy).padEnd(65537))
  await assert.rejects(s.configure(),bad)
  await writeFile(s.path,'{')
  await assert.rejects(s.configure(),bad)
  await unlink(s.path)
  await assert.rejects(s.configure(),bad)
})

test('grant limits are atomic per run and audit records contain only metadata',async t=>{
  const s = await setup(t)
  const begin = await s.configure()
  const first = begin()
  const input = {key:'Private input'}
  const pair = await Promise.allSettled([first(name,input),first(name,input)])
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(pair.find(x=>x.status==='rejected').reason.code,'tool_limit')
  await assert.rejects(first('Private undeclared name',input),denied)
  await assert.rejects(first('feed.other',input),denied)
  const second = begin()
  assert.deepEqual(await second(name,input),{text:'Private output'})
  assert.equal(s.calls.length,2)
  assert.equal(s.events.length,5)
  for (const event of s.events) {
    assert.deepEqual(Object.keys(event).sort(),['digest','elapsedMs','run','status','tool'])
    assert.equal(event.digest,digest)
    assert.ok(Number.isInteger(event.elapsedMs) && event.elapsedMs>=0)
  }
  assert.equal(new Set(s.events.slice(0,4).map(x=>x.run)).size,1)
  assert.notEqual(s.events[0].run,s.events[4].run)
  assert.deepEqual(s.events.map(x=>x.status).sort(),['ok','ok','permission_denied','permission_denied','tool_limit'])
  assert.equal(s.events[2].tool,'undeclared')
  assert.doesNotMatch(JSON.stringify(s.events),/Private/)
})

test('prompt requires literal approval and cannot mutate the validated payload',async t=>{
  const s = await setup(t)
  await s.setGrant({mode:'prompt'})
  for (const answer of [false,undefined,'yes',1]) {
    const begin = await s.configure({approve:async()=>answer})
    await assert.rejects(begin()(name,{}),denied)
  }
  const begin = await s.configure({approve:async request=>{
    assert.equal(request.name,name)
    request.args.selected = 'other'
    return true
  }})
  await begin()(name,{selected:'original'})
  assert.deepEqual(s.calls,[{selected:'original'}])
})

test('changing or removing the policy revokes a grant even during a prompt',async t=>{
  const s = await setup(t)
  const begin = await s.configure()
  await s.setGrant({mode:'prompt'})
  await assert.rejects(begin()(name,{}),denied)
  const prompt = await s.configure({approve:async()=>{
    await unlink(s.path)
    return true
  }})
  await assert.rejects(prompt()(name,{}),denied)
  assert.equal(s.calls.length,0)
})

test('HTTPS requires an explicit schema and rejects unapproved data before dispatch',async t=>{
  const s = await setup(t)
  const tool = {type:'https',url:'https://example.invalid/query'}
  const requests = []
  t.mock.method(https,'request',(target,opts,receive)=>{
    const req = new EventEmitter()
    req.end = body=>{
      requests.push({url:target.href,body})
      const stream = Readable.from([Buffer.from('{"ok":true}')])
      receive(Object.assign(stream,{statusCode:200,headers:{'content-type':'application/json'}}))
    }
    return req
  })
  await s.setGrant({tool})
  await assert.rejects(s.configure(),bad)
  const input = {type:'object',additionalProperties:false,required:['query'],
    properties:{query:{type:'string',enum:['latest']}}}
  await s.setGrant({tool,input})
  const call = (await s.configure())()
  for (const args of [null,[],{}, {query:'private'}, {query:'latest',url:'other'}])
    await assert.rejects(call(name,args),denied)
  assert.deepEqual(requests,[])
  assert.deepEqual(await call(name,{query:'latest'}),{ok:true})
  assert.deepEqual(requests,[{url:tool.url,body:'{"query":"latest"}'}])
})

test('aborted requests, missing grants and tool exceptions fail closed without leaking details',async t=>{
  const s = await setup(t)
  const call = (await s.configure())()
  await assert.rejects(call(name,{}, {signal:AbortSignal.abort()}),denied)
  const broken = await s.configure({model:async()=>{throw Error('Private backend error')}})
  await assert.rejects(broken()(name,{}),err=>{
    assert.equal(err.code,'tool_failed')
    assert.doesNotMatch(err.stack,/Private/)
    return true
  })
  await s.write({digest,grants:{}})
  await assert.rejects((await s.configure())()(name,{}),denied)
  assert.equal(s.calls.length,0)
  assert.deepEqual(s.events.map(e=>e.status),['permission_denied','tool_failed','permission_denied'])
  assert.doesNotMatch(JSON.stringify(s.events),/Private/)
})
