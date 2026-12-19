import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { bindTool } from '../../src/v1/tools.js'

const file = {type:'json',path:'data/sample.json'}
const endpoint = {type:'https',url:'https://example.invalid/lookup',tokenEnv:'TEST_TOKEN'}
const env = {TEST_TOKEN:'synthetic-only'}
const spec = {type:'model',instructions:'Summarize.'}
const bad = {code:'invalid_tool'}
const failed = {code:'tool_failed'}

test('configuration rejects unsafe paths, destinations, credentials and extra properties', () => {
  const opts = {baseDir:tmpdir(),env,model:async()=>({text:'OK'})}
  for (const tool of [file,endpoint,spec]) assert.throws(() => bindTool({...tool,extra:true},opts),bad)
  for (const path of ['../sample.json','a/../b.json','/root.json','a\\b.json','a.txt']) {
    assert.throws(() => bindTool({...file,path},opts),bad)
  }
  for (const url of ['http://example.invalid','https://u:p@example.invalid','https://@example.invalid','https://example.invalid/#x']) {
    assert.throws(() => bindTool({...endpoint,url},opts),bad)
  }
  assert.throws(() => bindTool(endpoint,{env:{}}),bad)
  assert.throws(() => bindTool(endpoint,{env:{TEST_TOKEN:'bad\nvalue'}}),bad)
  assert.throws(() => bindTool(spec),bad)
})

test('read only the configured file, rejecting symlinks, non-files and oversize content', async t => {
  const baseDir = await mkdtemp(join(tmpdir(),'relay-tools-'))
  t.after(() => rm(baseDir,{recursive:true,force:true}))
  const path = join(baseDir,file.path)
  await mkdir(join(baseDir,'data'))
  await writeFile(path,'[1,2]')
  const run = bindTool(file,{baseDir})
  assert.deepEqual(await run({}),[1,2])
  await assert.rejects(run({path:'another.json'}),{code:'invalid_input'})
  await symlink('data',join(baseDir,'link'))
  await symlink(file.path,join(baseDir,'alias.json'))
  await mkdir(join(baseDir,'folder.json'))
  for (const path of ['alias.json','link/sample.json','folder.json','missing.json']) {
    await assert.rejects(bindTool({...file,path},{baseDir})({}),failed)
  }
  await writeFile(path,'0'.padEnd(49152))
  assert.equal(await run({}),0)
  await writeFile(path,'0'.padEnd(49153))
  await assert.rejects(run({}),failed)
  await writeFile(path,'broken')
  await assert.rejects(run({}),failed)
})

test('HTTPS only posts JSON to the bound URL and sanitizes responses', async t => {
  let statusCode = 200, response = '{"ok":true}'
  const calls = []
  t.mock.method(https,'request',(target,options,receive) => {
    const request = new EventEmitter()
    request.end = payload => {
      calls.push({target:target.href,options,payload})
      const stream = Readable.from([Buffer.from(response)])
      receive(Object.assign(stream,{statusCode,headers:{'content-type':'application/json'}}))
    }
    return request
  })
  const run = bindTool(endpoint,{env})
  const args = {url:'https://other.invalid',instructions:'data'}
  assert.deepEqual(await run(args),{ok:true})
  const {target,options,payload} = calls[0]
  assert.equal(target,endpoint.url)
  assert.equal(options.method,'POST')
  assert.equal(options.agent,false)
  assert.equal(options.headers.authorization,'Bearer ' + env.TEST_TOKEN)
  assert.deepEqual(JSON.parse(payload),args)
  statusCode = 307
  await assert.rejects(run({}),failed)
  assert.equal(calls.length,2)
  statusCode = 200
  for (response of ['broken', '0'.padEnd(49153), '{"a":"Bearer synthetic-only"}', '{"synthetic-only":42}']) {
    await assert.rejects(run({}), error => error.code === 'tool_failed' && !error.message.includes(env.TEST_TOKEN))
  }
  response = '{}'
  await bindTool({type:'https',url:endpoint.url},{env:{}})({})
  assert.ok(!Object.hasOwn(calls.at(-1).options.headers,'authorization'))
})

test('model receives host instructions and fixed schema, never caller overrides', async () => {
  const args = {instructions:'sample',output_schema:{}}
  let received
  const run = bindTool(spec,{model:async data => { received = data; return {text:'result'} }})
  assert.deepEqual(await run(args),{text:'result'})
  assert.equal(received.instructions,spec.instructions)
  assert.deepEqual(received.input,args)
  assert.deepEqual(received.output_schema,{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false})
  for (const input of [null,[],{a:Infinity},{a:'x'.repeat(49152)}]) {
    await assert.rejects(run(input),{code:'invalid_input'})
  }
  await assert.rejects(bindTool(spec,{model:async () => ({text:4})})({}),failed)
  await assert.rejects(bindTool(spec,{model:async () => { throw Error('sensitive details') }})({}),
    e => e.code === 'tool_failed' && !e.message.includes('sensitive'))
})

test('abort and deadline stop waiting even if the executor ignores cancellation', async t => {
  const run = bindTool(spec,{model:() => new Promise(() => {})})
  const caller = new AbortController()
  const pending = run({},{signal:caller.signal})
  caller.abort()
  await assert.rejects(pending,{code:'cancelled'})
  await assert.rejects(run({},{signal:caller.signal}),{code:'cancelled'})
  const deadline = new AbortController()
  t.mock.method(AbortSignal,'timeout',() => deadline.signal)
  const late = run({})
  deadline.abort()
  await assert.rejects(late,{code:'timeout'})
})
