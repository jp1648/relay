import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {sandbox} from './sandbox.js'
import {appleExecute} from '../src/runtime/apple.js'
import {examples} from '../src/examples.js'

const fresh = [
  ['Added offline access to saved maps','Fixed a crash when renaming a route'],
  'I cannot sign in even after changing my password.',
  'Kai will book a room by Friday. Ava will print the agenda tomorrow.',
  'I need the updated schedule by noon. Hurry up.',
  'On Saturday, Pine Hill opened its first public swimming pool.'
]
async function call(client,name,args) {
  const result = await client.callTool({name,arguments:args},undefined,{timeout:110000})
  if (result.isError) throw Error(result.structuredContent?.message ?? 'MCP call failed')
  return result.structuredContent
}

await sandbox(async ({origin,publisher,recipient})=>{
  const clients = []
  try {
    for (const token of [publisher,recipient]) {
      const client = new Client({name:'relay-synthetic',version:'1.0'})
      clients.push(client)
      await client.connect(new StdioClientTransport({command:process.execPath,args:['src/client/mcp.js'],
        env:{AGENT_ORIGIN:origin,AGENT_TOKEN:token}}))
    }
    const [maya,sam] = clients
    for (const [i,{title,definition}] of examples.entries()) {
      const start = Date.now()
      const {url} = await call(maya,'deploy_agent',definition)
      const info = await call(sam,'inspect_agent',{url})
      const input = {[info.input_schema.required[0]]:fresh[i]}
      const task = {url,version:info.version,input}
      const result = await call(sam,'run_agent',task)
      assert.equal(result.status,'succeeded')
      const text = result.output[info.output_schema.required[0]]
      assert.ok(text.trim())
      if (i === 0) assert.match(text,/added.*offline.*fixed.*crash.*renaming/i)
      if (i === 1) assert.equal(text.trim(),'Account')
      assert.notDeepEqual(result.output,info.sample_result)
      const replay = await call(sam,'run_agent',{...task,request_id:result.request_id})
      assert.equal(replay.run_id,result.run_id)
      console.log(title,Date.now()-start,'ms',text)
    }
  } finally {
    await Promise.all(clients.map(client=>client.close()))
  }
},{execute:appleExecute})
