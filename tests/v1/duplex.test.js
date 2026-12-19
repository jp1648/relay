import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {runContainer} from '../../src/v1/docker.js'

const live = {skip:process.env.RELAY_DOCKER !== '1' && 'Set RELAY_DOCKER=1 to test local Docker.'}
const permission = {name:'feed.read',reason:'Read selected feed',maxCalls:1}
const message = {type:'tool',id:1,name:'feed.read',args:{item:3}}
function bundle(code,runtime='node',timeoutMs=5000) {
  const entrypoint = randomUUID() + (runtime==='node'?'.mjs':'.py')
  const manifest = {runtime,entrypoint,timeoutMs,permissions:[permission]}
  return {manifest,files:{[entrypoint]:Buffer.from(code).toString('base64')}}
}
const prefix = `
  import {createInterface} from 'node:readline'
  const lines = createInterface({input:process.stdin})[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await lines.next()).value)
  const send = data => console.log(JSON.stringify(data))
  const input = await read()
  const request = ${JSON.stringify(message)}
`
const waiting = prefix + 'send(request); await read()'

test('a tool-enabled agent without a broker fails closed',async () => {
  await assert.rejects(runContainer(bundle(waiting),{}),{code:'permission_denied'})
})

test('Node tool messages support fragmented UTF-8 lines and sequential replies',live,async () => {
  const agent = bundle(prefix + `
    const data = Buffer.from(JSON.stringify({...request,args:input})+'\\n')
    const split = data.indexOf('✓')+1
    process.stdout.write(data.subarray(0,split))
    await new Promise(resolve=>setTimeout(resolve,40))
    process.stdout.write(data.subarray(split))
    const first = await read()
    send({...request,id:2,args:{last:first.result}})
    const second = await read()
    send({type:'result',output:{first,second,token:!!process.env.RELAY_TOKEN}})
    if (!(await lines.next()).done) process.exit(9)
  `)
  agent.manifest.permissions = [{...permission,maxCalls:2}]
  const events = []
  const result = await runContainer(agent,{symbol:'✓'},{callTool:async(name,args,{signal})=>{
    events.push({name,args,aborted:signal.aborted})
    return events.length
  }})
  assert.deepEqual(events,[
    {name:'feed.read',args:{symbol:'✓'},aborted:false},
    {name:'feed.read',args:{last:1},aborted:false}
  ])
  assert.deepEqual(result,{first:{id:1,ok:true,result:1},second:{id:2,ok:true,result:2},token:false})
})

test('Python reads tool replies over stdin with networking disabled',live,async () => {
  const agent = bundle(`
import json, socket
args = json.loads(input())
print(json.dumps(dict(type='tool', name='feed.read', id=1, args=args)),flush=True)
result = json.loads(input())
print(json.dumps(dict(type='result',output=dict(value=result['result'], interfaces=[n for _,n in socket.if_nameindex()]))),flush=True)
  `,'python')
  const result = await runContainer(agent,{value:5},{callTool:(_,args)=>args.value+2})
  assert.deepEqual(result,{value:7,interfaces:['lo']})
})

test('broker exceptions abort the job and allow only sanitized error codes',live,async () => {
  for (const code of ['permission_denied','tool_limit','tool_failed','unknown']) {
    const callTool = () => { throw Object.assign(new Error('secret-mark'),{code}) }
    await assert.rejects(runContainer(bundle(waiting),{},{callTool}),err=>{
      assert.equal(err.code,code==='unknown'?'tool_failed':code)
      assert.doesNotMatch(err.stack + JSON.stringify(err),/secret-mark/)
      return true
    })
  }
})

test('invalid, oversized, trailing and concurrent messages abort',live,async () => {
  for (const code of [
    'send({...request,id:2})',
    'send({...request,args:[]})',
    'send({type:"result",output:null})',
    'send({type:"result",output:{}}); send(request)',
    'process.stdout.write("x".repeat(65537))',
    'console.error("x".repeat(65537)); send({type:"result",output:{}})',
    'process.stdout.write(JSON.stringify(request)+"\\n"+JSON.stringify({...request,id:2})+"\\n"); await read()',
    'send(request); await new Promise(r=>setTimeout(r,30)); send({...request,id:2}); await read()'
  ]) {
    let calls = 0
    const callTool = () => { calls++; return new Promise(()=>{}) }
    await assert.rejects(runContainer(bundle(prefix+code),{},{callTool}),{code:'invalid_output'})
    assert.ok(calls<=1)
  }
  await assert.rejects(runContainer(bundle(waiting),{},{callTool:()=> 'x'.repeat(65536)}),{code:'tool_limit'})
})

test('runner enforces hard cap even when broker permits more calls',live,async () => {
  let calls = 0
  const agent = bundle(prefix+'for(let id=1;id<=33;id++){send({...request,id});await read()}')
  await assert.rejects(runContainer(agent,{},{callTool:()=>++calls}),{code:'tool_limit'})
  assert.equal(calls,32)
})

test('cancel, deadline and lost guest abort outstanding calls and remove containers',live,async () => {
  for (const mode of ['cancel','deadline','exit']) {
    const controller = new AbortController()
    let brokerSignal
    const agent = bundle(mode==='exit'?prefix+'send(request);setTimeout(()=>process.exit(1),75)':waiting,
      'node',mode==='deadline'?1500:5000)
    const callTool = (_,args,{signal}) => {
      brokerSignal = signal
      if (mode==='cancel') controller.abort()
      return new Promise(()=>{})
    }
    await assert.rejects(runContainer(agent,{},{callTool,signal:controller.signal}),
      {code:mode==='deadline'?'timeout':'execution_failed'})
    assert.equal(brokerSignal?.aborted,true)
    const commands = execFileSync('docker',['ps','-a','--no-trunc','--filter','name=relay-run-',
      '--format','{{.Command}}'],{encoding:'utf8'})
    assert.ok(!commands.includes(agent.manifest.entrypoint))
  }
})
