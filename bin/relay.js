#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {join,basename} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {appleExecute} from '../src/runtime/apple.js'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {parseDocument,stringify} from 'yaml'
import {loadAgent,readSmall} from '../src/v1/agent.js'
import {pack,listFiles} from '../src/v1/package.js'
import {contract} from '../src/v1/contracts.js'
import {images} from '../src/v1/docker.js'
import {remoteAgent} from '../src/v1/remote.js'
import {startCloud} from '../src/v1/cloud.js'

const help=`Relay runtime 1.1
  relay sdk DIR --runtime node|python
  relay policy PACKAGE --trust public.pem --out host.policy.json
  relay init DIR --entry main.py|main.mjs [--include PATH ...]
  relay keygen DIR
  relay pack DIR --key private.pem --out agent.relay [--manifest FILE]
  relay images
  relay inspect PACKAGE --trust public.pem
  relay test|run|mcp PACKAGE --trust public.pem [--policy FILE]
  relay serve PACKAGE --trust public.pem [--policy FILE] [--port 8071] [--max-runs 100]
        [--host HOST --tls-cert FILE --tls-key FILE]
  relay inspect|run|mcp --remote ORIGIN --digest HEX

run reads one JSON object on stdin or --input FILE. Remote runs accept --request-id ID.
serve and remote commands use RELAY_TOKEN. Generate one with relay token FILE.
Only use trusted agents. Local packages contain readable code. See docs/runtime.md.`
const print=value=>console.log(JSON.stringify(value,null,2))
const save=(path,text)=>writeFile(path,text,{mode:0o600,flag:'wx'})
function objectSchema(field) {
  return {type:'object',additionalProperties:false,required:[field],properties:{[field]:{type:'string'}}}
}
async function stdin() {
  let size=0
  const parts=[]
  for await(const part of process.stdin) {
    size+=part.length
    if(size>65536) throw Error('Input exceeds 64 KiB.')
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}
async function main(){
  const opts=['policy','runtime','host','tls-cert','tls-key','entry','key','out','manifest','trust','port','max-runs','remote','digest','input','request-id']
  const {positionals:[cmd,target,...rest],values:v}=parseArgs({allowPositionals:true,
    options:{include:{type:'string',multiple:true},...Object.fromEntries(opts.map(k=>[k,{type:'string'}])),help:{type:'boolean',short:'h'}}})
  if(!cmd || v.help || cmd==='help') return console.log(help)
  if(rest.length) throw Error('Unexpected extra arguments.')
  const allowed={sdk:['runtime'],policy:['trust','out'],init:['entry','include'],pack:['key','out','manifest'],keygen:[],token:[],images:[],
    serve:['policy','trust','port','max-runs','host','tls-cert','tls-key'],test:['policy','trust'],inspect:['remote','digest','trust'],
    run:['policy','remote','digest','trust','input','request-id'],mcp:['policy','remote','digest','trust']}
  if(!Object.hasOwn(allowed,cmd) || Object.keys(v).some(k=>!allowed[cmd].includes(k))) throw Error('Invalid command or options. See relay help.')
  if(cmd==='images') return print(images)
  if(!target && !v.remote) throw Error('Missing target. See relay help.')
  if(cmd==='sdk'){
    if(!['node','python'].includes(v.runtime)) throw Error('Choose --runtime node or python.')
    const file=v.runtime==='node'?'relay.mjs':'relay.py'
    await save(join(target,file),await readFile(new URL('../sdk/'+file,import.meta.url)))
    return print({created:file})
  }
  if(cmd==='keygen') {
    const pair=generateKeyPairSync('ed25519')
    await mkdir(target,{mode:0o700})
    await save(join(target,'private.pem'),pair.privateKey.export({type:'pkcs8',format:'pem'}))
    await save(join(target,'public.pem'),pair.publicKey.export({type:'spki',format:'pem'}))
    return print({created:['private.pem','public.pem']})
  }
  if(cmd==='token') {
    await save(target,randomBytes(32).toString('hex')+'\n')
    return print({created:true})
  }
  if(cmd==='init'){
    const entry=v.entry
    if(!entry || !/\.(py|mjs|cjs|js)$/.test(entry) || entry.split('/').some(x=>!x||x.startsWith('.')||x.includes('\\')))
      throw Error('Use --entry with a relative Python or Node filename.')
    const name=basename(target).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'') || 'my-agent'
    const template={format:1,name,version:'1.0.0',runtime:entry.endsWith('.py')?'python':'node',
      entrypoint:entry,files:await listFiles(target,entry,v.include),timeoutMs:15000,description:'Describe your agent here.',
      input:objectSchema('text'),output:objectSchema('result'),example:{text:'Hello'}}
    await save(join(target,'relay.yaml'),stringify(template))
    return print({created:'relay.yaml',next:'Review files, schemas and sample before packing.'})
  }
  if(cmd==='pack') {
    if(!v.key || !v.out?.endsWith('.relay')) throw Error('Provide --key and --out FILE.relay.')
    let manifest
    if(v.manifest){
      const doc=parseDocument(await readSmall(v.manifest),{stringKeys:true})
      if(doc.errors.length || doc.warnings.length) throw Error('Invalid manifest.')
      manifest=doc.toJS({maxAliasCount:0})
    }
    const artifact=await pack(target,await readSmall(v.key,4096),manifest)
    contract(artifact.manifest)
    await save(v.out,JSON.stringify(artifact)+'\n')
    return print({name:artifact.manifest.name,version:artifact.manifest.version,digest:artifact.digest,files:artifact.manifest.files.length})
  }
  if(v.remote ? target || v.trust || v.policy!==undefined : v.digest || v['request-id']) throw Error('Choose either a local package or a pinned remote endpoint.')
  const interactive=process.stdin.isTTY && process.stderr.isTTY && (cmd==='test'||(cmd==='run'&&v.input))
  async function approve({name,signal}){
    const rl=createInterface({input:process.stdin,output:process.stderr})
    try {
      return await rl.question('Allow one '+name+' call under the configured policy? Arguments hidden. Type yes to allow: ',{signal})==='yes'
    } finally { rl.close() }
  }
  const agent=v.remote ? await remoteAgent(v.remote,v.digest,process.env.RELAY_TOKEN) : await loadAgent(target,v.trust,{
    policy:v.policy,model:appleExecute,approve:interactive?approve:undefined,
    audit:event=>console.error(JSON.stringify({event:'relay.tool',...event}))
  })
  if(cmd==='policy'){
    if(!v.out?.endsWith('.policy.json') || !agent.manifest.permissions)
      throw Error('Use a package requesting tools and --out FILE.policy.json.')
    await save(v.out,JSON.stringify({digest:agent.digest,grants:{}},null,2)+'\n')
    return print({digest:agent.digest,requested:agent.manifest.permissions,grants:{}})
  }
  if(!v.remote && ['serve','mcp'].includes(cmd) && agent.manifest.permissions && !v.policy)
    throw Error('Supply --policy for this package.')
  if(cmd==='inspect') return print({digest:agent.digest,manifest:agent.manifest})
  if(cmd==='mcp') return (await import('../src/v1/mcp.js')).connectAgent(agent)
  if(cmd==='serve'){
    const port=Number(v.port??8071),maxRuns=Number(v['max-runs']??100)
    if(!Number.isInteger(port)||port<0||port>65535||!Number.isSafeInteger(maxRuns)||maxRuns<1||maxRuns>1000)
      throw Error('Check port and --max-runs (1 to 1000).')
    const tls=v['tls-key']||v['tls-cert'] ? {key:await readSmall(v['tls-key']),cert:await readSmall(v['tls-cert'])}:undefined
    const service=await startCloud({bundle:agent.bundle,token:process.env.RELAY_TOKEN,port,maxRuns,host:v.host,tls,
      execute:(_,input,options)=>agent.run(input,options)})
    console.log(JSON.stringify({origin:service.origin,digest:agent.digest}))
    for(const event of ['SIGINT','SIGTERM']) process.once(event,()=>service.close())
    return
  }
  const input=cmd==='test'?agent.manifest.example:JSON.parse(v.input?await readSmall(v.input,65536):await stdin())
  const controller=new AbortController()
  const abort=()=>controller.abort()
  for(const event of ['SIGINT','SIGTERM']) process.once(event,abort)
  try { print(await agent.run(input,{requestId:v['request-id'],signal:controller.signal})) }
  finally { for(const event of ['SIGINT','SIGTERM']) process.off(event,abort) }
}
main().catch(error=>{
  const message=error instanceof SyntaxError ? 'Expected valid JSON.' : error.message
  console.error(JSON.stringify({error:error.code||'relay_error',message}))
  process.exitCode=1
})
