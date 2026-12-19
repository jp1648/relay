import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, rm, writeFile, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {loadAgent} from '../../src/v1/agent.js'
import {startCloud} from '../../src/v1/cloud.js'
import {remoteAgent} from '../../src/v1/remote.js'
import {stringify} from 'yaml'

const live = {skip:process.env.RELAY_DOCKER !== '1' && 'Use RELAY_DOCKER=1 for the local Docker bridge.'}
const cli = fileURLToPath(new URL('../../bin/relay.js',import.meta.url))
const exec = promisify(execFile)
const fixtures = [
  ['node','mjs',`
import {run} from './relay.mjs'
await run(async (input,callTool) => {
  const feed = await callTool('feed.read')
  return {text:input.prefix + feed.title}
})
`],
  ['python','py',`
from relay import run

def handler(data, call_tool):
    feed = call_tool('feed.read')
    return {"text": data["prefix"] + feed["title"]}

run(handler)
`]
]
const schema = key => ({
  type:'object', additionalProperties:false, required:[key], properties:{[key]:{type:'string'}}
})

for (const [runtime,ext,code] of fixtures) {
  test(runtime+' SDK through signed CLI package, denied then granted a local JSON feed',live,async t=>{
    const cwd = await mkdtemp(join(tmpdir(),'relay-bridge-'))
    t.after(()=>rm(cwd,{recursive:true,force:true}))
    async function relay(...args) {
      const {stdout} = await exec(process.execPath,[cli,...args],{cwd,timeout:30000})
      return JSON.parse(stdout)
    }
    const source = join(cwd,'agent')
    await mkdir(source)
    const entrypoint = 'main.'+ext
    const sdk = 'relay.'+ext
    assert.deepEqual(await relay('sdk','agent','--runtime',runtime),{created:sdk})
    await writeFile(join(source,entrypoint),code)
    await writeFile(join(source,'relay.yaml'),stringify({
      format:1,name:'feed-reader',version:'1.0.0',runtime,entrypoint,files:[entrypoint,sdk],
      timeoutMs:15000,description:'Read the host-selected feed title.',
      input:schema('prefix'),output:schema('text'),example:{prefix:'Latest · '},
      permissions:[{name:'feed.read',reason:'Read the selected title',maxCalls:1}]
    }))
    await relay('keygen','keys')
    const {digest} = await relay('pack','agent','--key','keys/private.pem','--out','agent.relay')
    const trust = ['agent.relay','--trust','keys/public.pem']
    await relay('policy',...trust,'--out','host.policy.json')
    const path = join(cwd,'host.policy.json')
    const policy = JSON.parse(await readFile(path,'utf8'))
    assert.deepEqual(policy,{digest,grants:{}})
    const title = randomUUID()
    await writeFile(join(cwd,'feed.json'),JSON.stringify({title}),{mode:0o600})
    const execute = () => relay('test',...trust,'--policy','host.policy.json')
    await assert.rejects(execute(),error=>{
      assert.equal(error.code,1)
      assert.match(error.stderr,/permission_denied/)
      assert.ok(!error.stderr.includes(title) && !error.stdout.includes(title))
      return true
    })
    policy.grants['feed.read'] = {mode:'allow',maxCalls:1,tool:{type:'json',path:'feed.json'}}
    await writeFile(path,JSON.stringify(policy))
    const expected = {text:'Latest · '+title}
    assert.deepEqual(await execute(),expected)

    const events = []
    const host = await loadAgent(join(cwd,'agent.relay'),join(cwd,'keys/public.pem'),
      {policy:path,audit:event=>events.push(event)})
    const token = randomUUID()
    const service = await startCloud({bundle:host.bundle,token,
      execute:(_,input,options)=>host.run(input,options)})
    t.after(()=>service.close())
    const client = await remoteAgent(service.origin,digest,token)
    assert.deepEqual(client.manifest.permissions,host.manifest.permissions)
    const requestId = randomUUID()
    const input = host.manifest.example
    assert.deepEqual(await client.run(input,{requestId}),expected)
    await rm(path)
    // Completed retries return the prior response. Fresh requests need a current grant.
    assert.deepEqual(await client.run(input,{requestId}),expected)
    await assert.rejects(client.run(input),/HTTP 403/)
    assert.deepEqual(events.map(e=>e.status),['ok','permission_denied'])
  })
}
