import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntime, fixtureExecute } from '../../src/runtime/index.js'
import fixture from '../../swarm/handoff.json' with { type: 'json' }

const maya = { id: 'maya', scopes: ['deploy', 'publish'] }
const sam = { id: 'sam', scopes: ['use'] }
const { deploy, run } = fixture
async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'runtime-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const ctx = { calls: 0, adapter: fixtureExecute }
  ctx.open = () => createRuntime({ origin: 'http://127.0.0.1:8888', dataDir,
    execute(args) { ctx.calls++; return ctx.adapter(args) } })
  ctx.runtime = await ctx.open()
  return ctx
}

test('deploy, reopen, inspect, invoke and replay across restart', async t => {
  const c = await setup(t)
  const released = await c.runtime.deploy_agent(maya, deploy)
  const { url, sample_result } = released
  assert.equal(sample_result.summary, deploy.example.changes.join(' | '))
  const api = await c.open()
  assert.deepEqual(await api.deploy_agent(maya, deploy), released)
  assert.deepEqual(await api.inspect_agent(null, {url}), {...fixture.inspected, url, sample_result})
  const body = {...run, url}
  const result = await api.run_agent(sam, body)
  assert.equal(result.output.summary, run.input.changes.join(' | '))
  assert.deepEqual(await (await c.open()).run_agent(sam, body), result)
  assert.equal(c.calls, 2)
})

test('reject unauthorized or invalid requests before dispatch', async t => {
  const c = await setup(t)
  const api = c.runtime
  await assert.rejects(api.deploy_agent(sam, deploy), {status: 403})
  await assert.rejects(api.deploy_agent(maya, {...deploy, example: {}}), {status: 422, path: '/example/changes'})
  await assert.rejects(api.run_agent(null, run), {status: 401})
  await assert.rejects(api.run_agent(sam, run), {status: 404})
  assert.equal(c.calls, 0)
  const { url } = await api.deploy_agent(maya, deploy)
  await assert.rejects(api.run_agent(sam, {...run, url, input: {}}), {status: 422, path: '/changes'})
  await assert.rejects(api.run_agent(sam, {...run, url, version: 2}), {status: 409})
  assert.equal(c.calls, 1)
})

test('concurrent retries dispatch once and changed payload conflicts', async t => {
  const c = await setup(t)
  const {url} = await c.runtime.deploy_agent(maya, deploy)
  const results = await Promise.all(Array.from({length: 20}, () => c.runtime.run_agent(sam, {...run, url})))
  assert.equal(new Set(results.map(x => x.run_id)).size, 1)
  await assert.rejects(c.runtime.run_agent(sam, {...run, url, input: deploy.example}), {status: 409})
  assert.equal(c.calls, 2)
})

test('malformed results cannot publish or complete a run', async t => {
  const c = await setup(t)
  c.adapter = () => ({summary: false})
  await assert.rejects(c.runtime.deploy_agent(maya, deploy), {status: 502})
  c.adapter = fixtureExecute
  const {url} = await c.runtime.deploy_agent(maya, deploy)
  c.adapter = () => ({})
  await assert.rejects(c.runtime.run_agent(sam, {...run, url}), {status: 502})
})
