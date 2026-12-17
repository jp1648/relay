import test from 'node:test'
import assert from 'node:assert/strict'
import { appleExecute } from '../../src/runtime/apple.js'
import fixture from '../../swarm/handoff.json' with { type: 'json' }

const request = { ...fixture.deploy, input: fixture.run.input }
const live = { skip: process.env.APPLE_LIVE !== '1' && 'Set APPLE_LIVE=1 to exercise the on-device model.' }

test('Apple adapter checks byte and schema limits before execution', async () => {
  for (const [key, value] of [
    ['instructions', 'é'.repeat(2049)],
    ['input', { changes: ['a'.repeat(8193)] }],
    ['output_schema', { properties: {} }],
    ['output_schema', { properties: { ['x'.repeat(65)]: { type: 'string' } } }]
  ]) {
    await assert.rejects(appleExecute({ ...request, [key]: value }), { status: 422, path: '/' + key })
  }
})

test('Apple release notes reflect both fresh changes', live, async () => {
  const { summary } = await appleExecute(request)
  assert.match(summary, /dark mode/i)
  assert.match(summary, /keyboard/i)
  assert.doesNotMatch(summary, /CSV|duplicate rows/i)
})

test('Apple classifies a startup crash using a different schema', live, async () => {
  const result = await appleExecute({
    instructions: 'Classify the issue as bug, feature, or question. Use only one lowercase label.',
    input: { issue: 'The app crashes on startup.' },
    output_schema: {
      type: 'object', properties: { label: { type: 'string' } },
      required: ['label'], additionalProperties: false
    }
  })
  assert.deepEqual(result, { label: 'bug' })
})
