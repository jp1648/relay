import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import fixture from '../../swarm/handoff.json' with { type: 'json' }

const { AGENT_ORIGIN: origin, PUBLISHER_TOKEN: maya, RECIPIENT_TOKEN: sam } = process.env

async function post(route, payload, token, status, code) {
  const response = await fetch(origin + '/v1/' + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
    redirect: 'error'
  })
  assert.equal(response.status, status, route + ' expected ' + status + ', got ' + response.status)
  const text = await response.text()
  assert.ok(!text.includes(maya) && !text.includes(sam), 'credential in response')
  const body = JSON.parse(text)
  if (code) {
    assert.equal(body.code, code)
    assert.ok(typeof body.message === 'string' && body.message.length > 0)
    assert.ok(Object.keys(body).every(k => ['code', 'message', 'path'].includes(k)))
  }
  return body
}

test('G1 offline • Maya deploys, Sam receives only the URL', async t => {
  assert.ok(maya && sam && maya !== sam, 'requires two distinct harness credentials')
  const base = new URL(origin)
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && origin === base.origin)
  const deploy = { ...fixture.deploy, slug: 'release-' + randomUUID().slice(0, 8), request_id: randomUUID() }
  const deployed = await post('deployments', deploy, maya, 201)
  const { url } = deployed
  const link = new URL(url)
  assert.ok(link.origin === origin && /^\/s\/[^/]+$/.test(link.pathname))
  assert.equal(deployed.status, 'ready')
  assert.equal(deployed.visibility, 'unlisted')
  assert.equal(deployed.version, 1)
  const sample_result = { summary: deploy.example.changes.join(' | ') }
  assert.deepEqual(deployed.sample_result, sample_result)
  const info = await post('resolve', { url }, null, 200)
  assert.ok(isDeepStrictEqual(info, { ...fixture.inspected, url, sample_result }),
    'public contract mismatch or unexpected private fields')
  const run = { url, version: info.version, input: fixture.run.input, request_id: randomUUID() }
  const result = await post('runs', run, sam, 200)
  assert.ok(typeof result.run_id === 'string' && result.run_id.length > 0)
  assert.equal(result.version, info.version)
  assert.equal(result.status, 'succeeded')
  assert.deepEqual(result.output, { summary: run.input.changes.join(' | ') })
  t.diagnostic('fixture POST 201 → 200 → 200, run ID ' + result.run_id)

  await t.test('scope and authentication checks', async () => {
    await post('deployments', deploy, sam, 403, 'forbidden')
    await post('runs', run, null, 401, 'unauthenticated')
  })

  await t.test('malformed, unknown and off-origin links are unavailable', async () => {
    for (const missing of ['bad link', url + 'x', 'https://invalid.invalid' + link.pathname]) {
      const error = await post('resolve', { url: missing }, null, 404, 'unavailable')
      assert.ok(!error.message.includes(deploy.slug) && !error.message.includes(link.pathname))
    }
  })

  await t.test('invalid input identifies missing changes', async () => {
    const error = await post('runs', { ...run, request_id: randomUUID(), input: {} }, sam, 422, 'invalid_input')
    assert.equal(error.path, '/changes')
  })

  await t.test('identical retries replay, changed payload conflicts', async () => {
    assert.ok(isDeepStrictEqual(await post('deployments', deploy, maya, 201), deployed))
    assert.deepEqual(await post('runs', run, sam, 200), result)
    await post('runs', { ...run, input: deploy.example }, sam, 409, 'conflict')
  })
})
