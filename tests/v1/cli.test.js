import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {execFile,spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {promisify} from 'node:util'
import {mkdtemp,rm,readFile,writeFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {remoteAgent} from '../../src/v1/remote.js'
import {contract} from '../../src/v1/contracts.js'

const exe=fileURLToPath(new URL('../../bin/relay.js',import.meta.url))
const live={skip:process.env.RELAY_DOCKER!=='1' && 'Set RELAY_DOCKER=1'}
async function setup(t,name) {
  const cwd=await mkdtemp(join(tmpdir(),'relay-test-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const env={...process.env,RELAY_TOKEN:randomBytes(32).toString('hex')}
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[exe,...args],{cwd,env})).stdout)
  const example=fileURLToPath(new URL('../../examples/v1/'+name,import.meta.url))
  await cli('keygen','keys')
  const {digest}=await cli('pack',example,'--key','keys/private.pem','--out','test.relay')
  const args=['test.relay','--trust','keys/public.pem']
  return {cwd,env,cli,digest,args}
}
test('publisher keys, manifest init, verification, tampering and schema checks',async t=>{
  const {cli,cwd,args,digest}=await setup(t,'release-notes')
  assert.equal((await stat(join(cwd,'keys/private.pem'))).mode & 0o077,0)
  await writeFile(join(cwd,'main.mjs'),'')
  await writeFile(join(cwd,'helper.mjs'),'')
  await assert.rejects(cli('init',cwd,'--entry','main.mjs','--include','keys'))
  await cli('init',cwd,'--entry','main.mjs','--include','helper.mjs')
  assert.match(await readFile(join(cwd,'relay.yaml'),'utf8'),/helper.mjs/)
  await assert.rejects(cli('init',cwd,'--entry','main.mjs'))
  assert.match(await readFile(join(cwd,'relay.yaml'),'utf8'),/main.mjs/)
  const data=await cli('inspect',...args)
  assert.equal(data.digest,digest)
  const schema=contract(data.manifest)
  assert.throws(()=>schema.input({changes:[]}),{code:'invalid_input'})
  assert.throws(()=>schema.output({wrong:true}),{code:'invalid_output'})
  data.manifest.input.properties.changes.items.pattern='anything'
  assert.throws(()=>contract(data.manifest))
  await assert.rejects(cli('inspect','test.relay'))
  const path=join(cwd,'test.relay')
  const artifact=JSON.parse(await readFile(path,'utf8'))
  artifact.manifest.description='Modified'
  await writeFile(path,JSON.stringify(artifact))
  await assert.rejects(cli('test',...args),/digest mismatch/)
})
test('buyer refuses plaintext remote targets and missing credentials',async()=>{
  await assert.rejects(remoteAgent('http://example.org'),/HTTPS/)
  await assert.rejects(remoteAgent('https://example.org/path'),/HTTPS/)
  await assert.rejects(remoteAgent('https://example.org','a'.repeat(64)),/RELAY_TOKEN/)
})
test('Python package through local CLI, standalone server and remote MCP',live,async t=>{
  const {cwd,env,cli,digest,args}=await setup(t,'issue-router')
  assert.deepEqual(await cli('test',...args),{team:'Billing'})
  await writeFile(join(cwd,'in.json'),JSON.stringify({issue:'I cannot sign in.'}))
  const output=await cli('run',...args,'--input','in.json')
  assert.deepEqual(output,{team:'Account'})
  const service=spawn(process.execPath,[exe,'serve',...args,'--port','0'],{cwd,env,stdio:['ignore','pipe','inherit']})
  t.after(async()=>{if(service.exitCode===null){const done=once(service,'exit');service.kill();await done}})
  const reader=createInterface({input:service.stdout})
  const [line]=await once(reader,'line',{signal:AbortSignal.timeout(10000)})
  const {origin}=JSON.parse(line)
  const remote=['--remote',origin,'--digest',digest]
  await assert.rejects(cli('inspect','--remote',origin,'--digest','0'.repeat(64)),/digest mismatch/)
  assert.deepEqual(await cli('run',...remote,'--request-id','trial','--input','in.json'),output)
  const buyer=new Client({name:'buyer',version:'1.0.0'})
  await buyer.connect(new StdioClientTransport({command:process.execPath,args:[exe,'mcp',...remote],env:{RELAY_TOKEN:env.RELAY_TOKEN}}))
  t.after(()=>buyer.close())
  const info=(await buyer.callTool({name:'inspect_agent',arguments:{}})).structuredContent
  assert.equal(info.digest,digest)
  assert.ok(!info.files && !info.entrypoint && !info.example)
  const result=await buyer.callTool({name:'run_agent',arguments:{input:{issue:'How do I change the color?'}}})
  assert.deepEqual(result.structuredContent,{team:'Support'})
})
test('Node package is runnable through the installed CLI contract',live,async t=>{
  const {cli,args}=await setup(t,'release-notes')
  assert.deepEqual(await cli('test',...args),{notes:'- Added keyboard shortcuts\n- Fixed export'})
})

test('cloud service refuses plaintext public binding',async t=>{
  const {cli,args}=await setup(t,'issue-router')
  await assert.rejects(cli('serve',...args,'--host','0.0.0.0','--port','0'),/requires TLS/)
})

test('buyer verifies TLS and runs with only the origin, token and pinned digest',live,async t=>{
  const {cwd,env,digest,args}=await setup(t,'issue-router')
  await promisify(execFile)('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','tls.key','-out','tls.pem'],{cwd})
  const service=spawn(process.execPath,[exe,'serve',...args,'--port','0','--tls-key','tls.key','--tls-cert','tls.pem'],
    {cwd,env,stdio:['ignore','pipe','inherit']})
  t.after(async()=>{if(service.exitCode===null){const done=once(service,'exit');service.kill();await done}})
  const [line]=await once(createInterface({input:service.stdout}),'line',{signal:AbortSignal.timeout(10000)})
  const {origin}=JSON.parse(line)
  assert.ok(origin.startsWith('https://'))
  await writeFile(join(cwd,'request.json'),JSON.stringify({issue:'Where is my refund?'}))
  const childEnv={...env,NODE_EXTRA_CA_CERTS:join(cwd,'tls.pem')}
  const run=()=>promisify(execFile)(process.execPath,[exe,'run','--remote',origin,'--digest',digest,'--input','request.json'],{cwd,env:childEnv})
  assert.deepEqual(JSON.parse((await run()).stdout),{team:'Billing'})
  childEnv.RELAY_TOKEN=randomBytes(32).toString('hex')
  await assert.rejects(run(),/HTTP 401/)
})
