import { startPilot } from '../../src/pilot/server.js'
import { fixtureExecute } from '../../src/runtime/index.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { sandbox } from '../../scripts/sandbox.js'
import fixture from '../../swarm/handoff.json' with { type: 'json' }

async function connect(t, origin, token = '') {
  const client = new Client({name:'handoff-test', version:'1.0.0'})
  t.after(() => client.close())
  await client.connect(new StdioClientTransport({
    command:process.execPath, args:['src/client/mcp.js'],
    env:{ AGENT_ORIGIN:origin, AGENT_TOKEN:token }
  }))
  return client
}

async function call(client, name, args, errorCode) {
  const response = await client.callTool({name, arguments:args}, undefined, {timeout:110_000})
  const data = response.structuredContent
  assert.deepEqual(JSON.parse(response.content[0].text), data)
  assert.equal(response.isError, Boolean(errorCode))
  if (errorCode) assert.equal(data.code, errorCode)
  return data
}

test('MCP stdio hands off a URL across independent accounts and replays writes', t =>
  sandbox(async ({origin,publisher,recipient}) => {
    const [maya,sam] = await Promise.all([connect(t,origin,publisher),connect(t,origin,recipient)])
    const {tools} = await sam.listTools()
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['deploy_agent','inspect_agent','run_agent'])
    const {request_id,visibility,...definition} = fixture.deploy
    const deployed = await call(maya,'deploy_agent',definition)
    assert.equal(deployed.visibility,'unlisted')
    assert.ok(deployed.request_id)
    assert.deepEqual(await call(maya,'deploy_agent',{...definition,request_id:deployed.request_id}),deployed)
    const {url} = deployed
    const info = await call(sam,'inspect_agent',{url})
    assert.equal(info.owner,'maya')
    assert.equal(info.instructions,undefined)
    assert.deepEqual(info.input_schema,definition.input_schema)
    const task = {url,version:info.version,input:fixture.run.input}
    const result = await call(sam,'run_agent',task)
    assert.equal(result.output.summary,task.input.changes.join(' | '))
    assert.ok(result.request_id)
    assert.ok(result.run_id)
    const retry = {...task,request_id:result.request_id}
    assert.deepEqual(await call(sam,'run_agent',retry),result)
    await call(sam,'run_agent',{...retry,input:definition.example},'conflict')
    await call(sam,'deploy_agent',fixture.deploy,'forbidden')
    await call(sam,'inspect_agent',{url:fixture.deployed.url},'unavailable')
    const invalid = await call(sam,'run_agent',{...task,input:{}},'invalid_input')
    assert.equal(invalid.path,'/changes')
  }))

test('MCP permits anonymous inspection only and refuses external service origins', t =>
  sandbox(async ({origin,publisher}) => {
    const [anonymous,external] = await Promise.all([connect(t,origin),connect(t,'https://agents.example',publisher)])
    await call(anonymous,'inspect_agent',{url:origin+'/s/unknown'},'unavailable')
    await call(anonymous,'deploy_agent',fixture.deploy,'unauthenticated')
    await call(external,'deploy_agent',fixture.deploy,'configuration')
  }))

async function pilotKey(origin,username) {
  const headers = { origin, 'content-type':'application/json' }
  async function post(path,body) {
    const config = await fetch(origin+'/ui/config',{headers})
    headers['x-relay-csrf'] = (await config.json()).csrf
    const response = await fetch(origin+'/ui/'+path,{method:'POST',headers,body:JSON.stringify(body)})
    assert.equal(response.status,200,path)
    if (response.headers.has('set-cookie')) headers.cookie = response.headers.get('set-cookie').split(';')[0]
    return response.json()
  }
  await post('signup',{username,password:crypto.randomUUID()})
  return (await post('key',{action:'create',scope:'all'})).key
}

test('pilot MCP search covers public browsing, owner-only listings, pagination and private defaults', async t => {
  const {origin,close} = await startPilot({file:':memory:',execute:fixtureExecute})
  t.after(close)
  const [maya,sam] = await Promise.all([pilotKey(origin,'Maya'),pilotKey(origin,'Sam')])
  const [guest,author,other] = await Promise.all([
    connect(t,origin),connect(t,origin,maya),connect(t,origin,sam)
  ])
  const {tools} = await guest.listTools()
  assert.equal(tools.find(x=>x.name==='search_agents').annotations.readOnlyHint,true)
  const {request_id,visibility,...definition} = fixture.deploy
  const publish = (slug,visibility) => call(author,'deploy_agent',{...definition,slug,name:slug,visibility})
  const hidden = await publish('private-draft')
  assert.equal(hidden.visibility,'private')
  const unlisted = await publish('unlisted-example','unlisted')
  const first = await publish('atlas','public')
  const second = await publish('comet','public')
  const inspect = await call(author,'inspect_agent',{url:hidden.url})
  assert.equal(inspect.visibility,'private')
  const browse = (client,params = {}) => call(client,'search_agents',params)
  const urls = result => result.agents.map(agent=>agent.url).sort()
  assert.deepEqual(urls(await browse(guest)),[first.url,second.url].sort())
  assert.deepEqual(urls(await browse(author)),[first.url,second.url].sort())
  const match = await browse(guest,{q:'atlas'})
  assert.deepEqual(urls(match),[first.url])
  const {url} = match.agents[0]
  const {version} = await call(guest,'inspect_agent',{url})
  const run = await call(other,'run_agent',{url,version,input:fixture.run.input})
  assert.equal(run.output.summary,fixture.run.input.changes.join(' | '))
  const page = await browse(guest,{limit:1})
  const next = await browse(guest,{limit:1,offset:1})
  assert.equal(page.hasMore,true)
  assert.equal(next.hasMore,false)
  assert.deepEqual([...urls(page),...urls(next)].sort(),[first.url,second.url].sort())
  await call(guest,'search_agents',{scope:'mine'},'unauthenticated')
  assert.deepEqual(urls(await browse(other,{scope:'mine'})),[])
  assert.deepEqual(urls(await browse(author,{scope:'mine'})),[first.url,second.url,hidden.url,unlisted.url].sort())
  for (const args of [{limit:31},{offset:-1},{scope:'all'}]) {
    const result = await guest.callTool({name:'search_agents',arguments:args})
    assert.equal(result.isError,true)
  }
})
