import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import {examples} from '../src/examples.js'

const origin=(await readFile('.local/pilot/origin.txt','utf8')).trim()
assert.match(origin,/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/)
const invite=(await readFile('.local/pilot/invite.txt','utf8')).trim()
async function account(role) {
  let cookie='',csrf=''
  async function req(route,data,status=200){
    const r=await fetch(origin+'/ui/'+route,{
      method:data?'POST':'GET',redirect:'error',headers:{origin,cookie,'content-type':'application/json','x-relay-csrf':csrf},
      body:JSON.stringify(data),signal:AbortSignal.timeout(30000)})
    assert.equal(r.status,status,route+' returned '+r.status)
    if(r.headers.has('set-cookie')){
      assert.match(r.headers.get('set-cookie'),/; Secure/)
      cookie=r.headers.get('set-cookie').split(';')[0]
    }
    const result=await r.json()
    if (result.csrf) csrf=result.csrf
    return result
  }
  assert.equal((await req('config')).inviteRequired,true)
  const username='relay_'+role+'_'+randomUUID().slice(0,8)
  await req('signup',{username,password:randomUUID(),invite})
  assert.equal((await req('config')).user.username,username)
  const {key}=await req('key',{action:'create',scope:role==='author'?'all':'use'})
  const client=new Client({name:'trial',version:'1'})
  await client.connect(new StdioClientTransport({command:process.execPath,args:['src/client/mcp.js'],
    env:{RELAY_HTTPS:'1',AGENT_ORIGIN:origin,AGENT_TOKEN:key}}))
  return {
    req,
    async tool(name,args){
      const result=await client.callTool({name,arguments:args},undefined,{timeout:110000})
      assert.ok(!result.isError,result.structuredContent?.code)
      return result.structuredContent
    },
    async close(){
      await client.close()
      await req('key',{action:'revoke'})
      await req('logout',{})
    }
  }
}
const maya=await account('author')
try {
  const sam=await account('reader')
  try {
    const {url}=await maya.tool('deploy_agent',{...examples[1].definition,name:'Support desk · Route an issue'})
    const info=await sam.tool('inspect_agent',{url})
    assert.equal(info.visibility,'unlisted')
    const task={url,input:{issue:'I cannot sign in to my account after a password reset.'},version:info.version,request_id:randomUUID()}
    const result=await sam.tool('run_agent',task)
    assert.equal(result.output.team,'Account')
    assert.equal((await sam.tool('run_agent',task)).run_id,result.run_id)
    const report=await maya.req('dashboard')
    assert.equal(report.agents[0].runs,1)
    assert.equal(report.history.find(x=>!x.own).output,undefined)
    assert.equal((await sam.req('dashboard')).usage.used,1)
    console.log('Verified live HTTPS MCP handoff, retry, history separation and quota.')
    console.log('Synthetic example',url)
  } finally {await sam.close()}
} finally {await maya.close()}
