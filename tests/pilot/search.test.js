import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../../src/pilot/store.js'
import { fixtureExecute } from '../../src/runtime/index.js'
import fixture from '../../swarm/handoff.json' with { type: 'json' }

const account = username => ({
  id: username + '-id', username, scopes: ['use', 'deploy', 'publish'], active: () => true
})
const maya = account('maya')
const sam = account('sam')
const empty = {agents: [], hasMore: false}
const ids = result => result.agents.map(agent => agent.id)

function open(t, file = ':memory:') {
  const db = new DatabaseSync(file)
  const close = () => { if (db.isOpen) db.close() }
  t.after(close)
  const store = createStore({db, origin: 'http://127.0.0.1:8070', execute: fixtureExecute})
  async function add(owner, slug, visibility = 'public', extra = {}) {
    return store.deploy_agent(owner, {
      ...fixture.deploy, slug, request_id: 'create-' + slug, ...extra, visibility
    })
  }
  return {...store, close, add}
}

test('public browse and matching follow publishing, pausing and access changes immediately', async t => {
  const s = open(t)
  const {id} = await s.add(maya, 'digest', 'private')
  const change = action => s.manage(maya, {id, action})
  function check(publiclyVisible) {
    for (const query of [{}, {q:'  '}, {scope:'public', q:'dig'}]) {
      for (const actor of [null, sam, maya]) {
        const result = s.search(actor, query)
        if (publiclyVisible) assert.deepEqual(ids(result), [id])
        else assert.deepEqual(result, empty)
      }
    }
  }
  check(false)
  assert.throws(() => s.manage(sam,{id,action:'public'}))
  change('public')
  check(true)
  change('pause')
  check(false)
  assert.equal(s.search(maya, {scope:'mine',q:'dig'}).agents[0].paused, true)
  change('resume')
  check(true)
  change('unlisted')
  check(false)
  change('public')
  check(true)
  change('private')
  check(false)
})

test('mine requires active authentication and isolates even paused or hidden agents by owner', async t => {
  const s = open(t)
  const privateAgent = await s.add(maya, 'team-internal', 'private')
  const link = await s.add(maya, 'team-preview', 'unlisted')
  const published = await s.add(maya, 'team-alpha')
  const other = await s.add(sam, 'team-beta')
  s.manage(maya, {id:link.id,action:'pause'})
  for (const actor of [null, {...maya, active:()=>false}]) {
    assert.throws(() => s.search(actor, {scope:'mine'}), {status:401})
  }
  for (const q of ['', 'team']) {
    const mine = {scope:'mine',q}
    assert.deepEqual(ids(s.search(maya,mine)).sort(), [privateAgent.id,link.id,published.id].sort())
    assert.deepEqual(ids(s.search(sam,mine)), [other.id])
    assert.deepEqual(s.search(sam,{...mine,limit:1}).hasMore, false)
    assert.deepEqual(ids(s.search(null,{q})).sort(), [published.id, other.id].sort())
  }
})

test('Unicode prefix terms match across metadata fields only and never expose private content', async t => {
  const s = open(t)
  const agent = await s.add(maya, 'quartz-notes', 'public', {
    name:'Résumé 東京駅', description:'Orchid updates',
    instructions:'Summarize confidentialgarnet.',
    example:{changes:['sampletopaz']}
  })
  await s.add(sam, 'quartz-report', 'public', {name:'Reports',description:'Orchid reports'})
  await s.run_agent(sam,{...fixture.run,url:agent.url,input:{changes:['calleremerald']}})
  for (const q of ['résu', '東京', 'MAY', 'qua orch résu may', '東京,ORC', 'note']) {
    const result = s.search(null,{q})
    assert.deepEqual(ids(result),[agent.id])
    assert.deepEqual(result.agents[0],{
      id:agent.id, name:'Résumé 東京駅', url:agent.url, visibility:'public', paused:false,
      runs:1, owner:'maya', description:'Orchid updates', slug:'quartz-notes'
    })
  }
  for (const q of ['orch missing','uartz','confidentialgarnet','sampletopaz','calleremerald',
    '***','?!_#','"() -:', '🌲']) {
    assert.deepEqual(s.search(null,{q}),empty)
    assert.deepEqual(s.search(maya,{q,scope:'mine'}),empty)
  }
})

test('stable pagination filters hidden agents before counting or slicing results', async t => {
  const s = open(t)
  const expected = []
  for (let i = 0; i < 14; i++) {
    const visible = i % 5 !== 0
    const row = await s.add(maya, 'item-' + i, visible ? 'public' : 'unlisted')
    if (visible) expected.push(row.id)
  }
  for (const q of ['', 'item']) {
    const first = s.search(null,{q})
    assert.equal(first.agents.length,10)
    assert.equal(first.hasMore,true)
    const tail = s.search(null,{q,offset:10,limit:1})
    assert.equal(tail.agents.length,1)
    assert.equal(tail.hasMore,false)
    const all = ids(s.search(null,{q,limit:30}))
    assert.deepEqual([...ids(first),...ids(tail)],all)
    assert.deepEqual(all.sort(),expected.sort())
    assert.deepEqual(s.search(null,{q,offset:11}),empty)
    assert.deepEqual(s.search(null,{q,offset:10000}),empty)
  }
})

test('search rejects out-of-range parameters and permits boundary values', t => {
  const s = open(t)
  for (const bad of [{q:0},{q:null},{limit:0},{limit:31},{limit:1.5},{offset:-1},{offset:10001},{offset:0.5},
    {scope:'everyone'},{q:'a'.repeat(161)},{q:Array.from({length:13},(_,i)=>'t'+i).join(' ')}]) {
    assert.throws(() => s.search(null,bad),{status:422})
  }
  for (const q of ['x'.repeat(160),Array.from({length:12},(_,i)=>'t'+i).join(' ')]) {
    assert.deepEqual(s.search(null,{q,limit:1,offset:0}),empty)
  }
})

test('file-backed search preserves metadata and visibility across repeated opens', async t => {
  const dir = mkdtempSync(join(tmpdir(),'pilot-fts-'))
  const file = join(dir,'store.sqlite')
  t.after(()=>rmSync(dir,{recursive:true}))
  const one = open(t,file)
  const visible = await one.add(maya,'river-live')
  const hidden = await one.add(sam,'river-private','private')
  one.close()
  const two = open(t,file)
  assert.deepEqual(ids(two.search(null,{q:'riv'})),[visible.id])
  assert.deepEqual(ids(two.search(sam,{scope:'mine',q:'riv'})),[hidden.id])
  two.manage(maya,{id:visible.id,action:'pause'})
  two.close()
  const three = open(t,file)
  assert.deepEqual(three.search(null,{q:'riv'}),empty)
  assert.equal(three.search(maya,{scope:'mine',q:'riv'}).agents[0].paused,true)
  three.close()
})
