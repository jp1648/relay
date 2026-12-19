import {randomUUID} from 'node:crypto'
import {dirname,resolve} from 'node:path'
import {constants} from 'node:fs'
import {open} from 'node:fs/promises'
import {bindTool} from './tools.js'
import {compile} from './contracts.js'

const object = x => !!x && typeof x==='object' && !Array.isArray(x)
function failure(code){
  const messages={
    invalid_policy:'Invalid host policy. Check the package digest, grants and tool configuration.',
    permission_denied:'Tool permission denied. Check the host policy and package digest.',
    tool_limit:'Per-run tool allowance exhausted.',
    tool_failed:'Tool execution failed.'
  }
  return Object.assign(Error(messages[code]),{code})
}

async function snapshot(path){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat=await file.stat()
    if(!stat.isFile() || stat.size>65536 || stat.nlink!==1 ||
       stat.uid!==process.getuid() || (stat.mode & 0o022)) throw failure('invalid_policy')
    return await file.readFile('utf8')
  } finally { await file.close() }
}

// Only the operator selects a policy. Neither package metadata nor incoming
// requests can change the grants or resolve a host resource by name.
export async function configureGateway(bundle,path,{approve,audit,model,env}={}){
  const requested=new Map((bundle.manifest.permissions??[]).map(p=>[p.name,p]))
  if(!path || !requested.size) throw failure('invalid_policy')
  const config=resolve(path)
  const bindings=new Map()
  let source
  try {
    source=await snapshot(config)
    const policy=JSON.parse(source)
    if(!object(policy) || Object.keys(policy).length!==2 || policy.digest!==bundle.digest ||
        !object(policy.grants)) throw failure('invalid_policy')
    for(const [name,grant] of Object.entries(policy.grants)){
      const permission=requested.get(name)
      if(!permission || !object(grant) || !['allow','prompt'].includes(grant.mode) ||
          !Number.isInteger(grant.maxCalls) || grant.maxCalls<1 || grant.maxCalls>permission.maxCalls ||
          Object.keys(grant).some(k=>!['mode','maxCalls','tool','input'].includes(k)) ||
          !object(grant.tool) || (grant.tool.type==='https' && !grant.input) ||
          (grant.mode==='prompt' && !approve)) throw failure('invalid_policy')
      const validate=grant.input===undefined ? null : compile(grant.input)
      const invoke=bindTool(grant.tool,{baseDir:dirname(config),env,model})
      bindings.set(name,{grant,invoke,validate})
    }
  } catch { throw failure('invalid_policy') }

  return function begin(){
    const id=randomUUID()
    const counts=new Map()
    return async function callTool(name,args,{signal}={}){
      const start=Date.now()
      const permission=requested.get(name)
      const entry=bindings.get(name)
      const event={run:id,digest:bundle.digest,tool:permission?.name??'undeclared'}
      let status='tool_failed'
      try {
        if(!entry || !object(args) || signal?.aborted) throw failure('permission_denied')
        const {grant,validate,invoke}=entry
        if(validate && !validate(args)) throw failure('permission_denied')
        const count=(counts.get(name)??0)+1
        if(count>grant.maxCalls) throw failure('tool_limit')
        counts.set(name,count)
        if(grant.mode==='prompt' && await approve({name,args:structuredClone(args),signal})!==true)
          throw failure('permission_denied')
        // A removed or replaced policy stops the next call, including after a prompt.
        if(await snapshot(config).catch(()=>null)!==source || signal?.aborted)
          throw failure('permission_denied')
        const result=await invoke(args,{signal})
        if(signal?.aborted) throw failure('tool_failed')
        status='ok'
        return result
      } catch(err) {
        status=['permission_denied','tool_limit'].includes(err.code)?err.code:'tool_failed'
        throw failure(status)
      } finally {
        audit?.({...event,status,elapsedMs:Date.now()-start})
      }
    }
  }
}
