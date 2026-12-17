import assert from 'node:assert/strict'
import {child,sandbox} from './sandbox.js'
import fixture from '../swarm/handoff.json' with {type:'json'}

await sandbox(async ({origin,publisher,recipient,restart}) => {
  const call = (verb,body,credential) => child(['src/client/cli.js',verb],
    {AGENT_ORIGIN:origin,AGENT_TOKEN:credential},body)
  const {url} = await call('deploy',fixture.deploy,publisher)
  assert.equal(new URL(url).origin,origin)
  console.log('Maya deployed an unlisted release-note agent in fixture mode.')
  await restart()
  const info = await call('inspect',{url})
  assert.equal(info.owner,'maya')
  assert.deepEqual(info.input_schema.required,['changes'])
  assert.equal('instructions' in info,false)
  console.log('After restart, anonymous inspection returned the schema and version',info.version)
  const input = {changes:['Added keyboard shortcuts','Fixed CSV imports']}
  const body = {url,version:info.version,input,request_id:'demo-1'}
  const result = await call('run',body,recipient)
  assert.equal(result.output.summary,input.changes.join(' | '))
  assert.equal(result.status,'succeeded')
  assert.ok(result.run_id)
  console.log('Sam received:',result.output.summary)
  await restart()
  const replay = await call('run',body,recipient)
  assert.equal(replay.run_id,result.run_id)
  console.log('Retry after second restart returned the original run ID.')
})
