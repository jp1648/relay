import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { startCloud } from '../../src/v1/cloud.js'

const token = randomUUID()
const info = { name:'Test', version:'1', description:'Echo', input:{type:'object'}, output:{type:'object'} }
const bundle = { manifest:{ ...info, privateData:'unpublished' }, files:{'code':'unpublished'}, digest:'test-digest' }
const body = { request_id:'first', digest:bundle.digest, input:{message:'Hello'} }

async function serve(t, options = {}) {
  const server = await startCloud({ bundle, token, execute:async (_,input) => input, ...options })
  t.after(server.close)
  return {
    get: (path, auth = token) => fetch(server.origin + path, {headers:auth ? {Authorization:'Bearer ' + auth} : {}}),
    run: (data = body, {type = 'application/json', signal, auth = token} = {}) =>
      fetch(server.origin + '/v1/runs', {method:'POST',signal,
        headers:{Authorization:'Bearer ' + auth,'Content-Type':type},
        body:typeof data === 'string' ? data : JSON.stringify(data)})
  }
}

test('cloud exposes only health and authenticated agent metadata', async t => {
  await assert.rejects(startCloud({bundle,token:'weak',execute:async () => {}}))
  const {get,run} = await serve(t)
  assert.deepEqual(await (await get('/health',null)).json(),{ok:true})
  assert.equal((await get('/v1/agent',null)).status,401)
  assert.equal((await run(body,{auth:'wrong'})).status,401)
  assert.deepEqual(await (await get('/v1/agent')).json(),{...info,digest:bundle.digest})
  assert.equal((await get('/v1/deployments')).status,404)
})

test('malformed, oversized, mismatched and unsupported requests never dispatch', async t => {
  let count = 0
  const {run} = await serve(t,{execute:async () => { count++ }})
  assert.equal((await run(body,{type:'text/plain'})).status,415)
  assert.equal((await run(' '.repeat(65537))).status,413)
  assert.equal((await run({...body,digest:'other'})).status,409)
  for (const bad of [JSON.stringify(body).replace('{"request_id"', '{"request_id":"duplicate","request_id"'),'{',null,[],{...body, input:null},{...body,code:'inline'},
    {...body,request_id:''},JSON.stringify(body).replace('"Hello"','1e400')]) {
    assert.equal((await run(bad)).status,400)
  }
  assert.equal(count,0)
})

test('simultaneous requests share one dispatch and successful retries bypass the process quota', async t => {
  let count = 0
  const {run} = await serve(t, {maxRuns:1,execute:async (loaded,input) => {
    count++
    assert.equal(loaded,bundle)
    await delay(25)
    return input
  }})
  const results = await Promise.all(Array.from({length:6},async () => (await run()).json()))
  assert.equal(count,1)
  assert.ok(results[0].run_id)
  for (const r of results) assert.deepEqual(r,{run_id:results[0].run_id,digest:bundle.digest,output:body.input})
  assert.deepEqual(await (await run()).json(),results[0])
  assert.equal((await run({...body,input:{}})).status,409)
  assert.equal((await run({...body,request_id:'another'})).status,429)
})

test('schema and executor failures do not expose internals', async t => {
  const {run} = await serve(t,{execute:async (_,input) => {
    if (input.mode === 'huge') return 'x'.repeat(65536)
    throw Object.assign(new Error(token), { code:input.mode })
  }})
  for (const [mode,status] of [['invalid_input',422],['huge',502],['other',502]]) {
    const response = await run({...body,request_id:mode,input:{mode}})
    assert.equal(response.status,status)
    const result = await response.json()
    assert.deepEqual(Object.keys(result).sort(),['code','message'])
    assert.ok(!JSON.stringify(result).includes(token))
  }
})

test('timeout aborts executor and slot stays occupied until actual exit', async t => {
  const release = Promise.withResolvers()
  const signals = []
  const {run} = await serve(t,{timeoutMs:35,execute:async (_,input,{signal}) => {
    signals.push(signal)
    await release.promise
    return input
  }})
  try {
    const results = await Promise.all(Array.from({length:4},(_,i) => run({...body,request_id:String(i)})))
    assert.ok(results.every(r => r.status === 504))
    assert.equal(signals.length,4)
    assert.ok(signals.every(s => s.aborted))
    assert.equal((await run()).status,429)
  } finally { release.resolve() }
})

test('disconnect aborts a run with no remaining clients', {timeout:3000}, async t => {
  const started = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  const {run} = await serve(t,{execute:async (_,input,{signal}) => {
    signal.addEventListener('abort',() => stopped.resolve(),{once:true})
    started.resolve()
    await stopped.promise
    return input
  }})
  const controller = new AbortController()
  const request = run(body,{signal:controller.signal})
  await started.promise
  controller.abort()
  await assert.rejects(request,{name:'AbortError'})
  await stopped.promise
})
