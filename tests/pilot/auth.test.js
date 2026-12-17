import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createAuth } from '../../src/pilot/auth.js'

const account = { username:'Case_1-A', password:'Synthetic test phrase 123' }
const ip = '127.0.0.1'
function setup(t, options = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return {db,...createAuth({db,...options})}
}

test('signup, invitation, input checks, secure cookie and logout', async t => {
  const auth = setup(t,{invite:'test-invitation'})
  for (const username of ['a','bad user','λ'.repeat(3),'x'.repeat(33)])
    await assert.rejects(auth.signup({...account,username},ip),{status:422})
  await assert.rejects(auth.signup({...account,password:'12345678901'},ip),{status:422})
  await assert.rejects(auth.signup(account,ip),{status:403})
  await assert.rejects(auth.signup({...account,invite:'incorrect'},ip),{status:403})
  const {cookie} = await auth.signup({...account,invite:'test-invitation'},ip)
  assert.match(cookie,/^__Host-agent_session=/)
  for (const flag of ['Path=/','HttpOnly','Secure','SameSite=Strict','Max-Age=604800'])
    assert.ok(cookie.split('; ').includes(flag))
  const header = 'other=1; ' + cookie.split(';')[0]
  const actor = auth.session(header)
  assert.equal(actor.username,account.username)
  assert.deepEqual(actor.scopes,['use','deploy','publish'])
  assert.ok(actor.active())
  assert.equal(auth.session('x'+cookie),null)
  assert.equal(auth.session(undefined),null)
  assert.match(auth.logout(header),/Max-Age=0/)
  assert.equal(auth.session(header),null)
  assert.equal(actor.active(),false)
  assert.throws(() => auth.key(actor,{action:'create',scope:'all'}),{status:403})
})

test('case-insensitive identity, salted passwords and independent sessions', async t => {
  const auth = setup(t,{secure:false})
  const {cookie} = await auth.signup(account,ip)
  assert.doesNotMatch(cookie,/Secure/)
  const login = {...account, username:account.username.toLowerCase()}
  await assert.rejects(auth.signup(login,ip),{status:409,code:'conflict'})
  await assert.rejects(auth.login({...login,password:'Incorrect password'},ip),{status:401})
  await assert.rejects(auth.login({...login,username:'unknown'},ip),{status:401})
  const second = await auth.login(login,ip)
  assert.notEqual(cookie,second.cookie)
  assert.equal(auth.session(cookie).id,auth.session(second.cookie).id)
  auth.logout(cookie)
  assert.ok(auth.session(second.cookie))
  await auth.signup({...account,username:'other'},ip)
  const rows = auth.db.prepare('SELECT salt,password_hash FROM auth_users').all()
  assert.notDeepEqual(rows[0].salt,rows[1].salt)
  assert.notDeepEqual(rows[0].password_hash,rows[1].password_hash)
})

test('one key per owner, scope changes rotate the key and old actors lose access immediately', async t => {
  const auth = setup(t)
  const user = auth.session((await auth.signup(account,ip)).cookie)
  const other = auth.session((await auth.signup({...account,username:'other'},ip)).cookie)
  assert.deepEqual(auth.keyStatus(user),{scope:null})
  assert.throws(() => auth.key(user,{action:'create',scope:'other'}),{status:422})
  const {key} = auth.key(user,{action:'create',scope:'all'})
  const full = auth.bearer(key)
  assert.equal(full.id,user.id)
  assert.deepEqual(full.scopes,user.scopes)
  assert.deepEqual(auth.keyStatus(user),{scope:'all'})
  assert.deepEqual(auth.keyStatus(other),{scope:null})
  assert.throws(() => auth.key(full,{action:'create',scope:'all'}),{status:403})
  const rotated = auth.key(user,{action:'create',scope:'use'}).key
  assert.equal(full.active(),false)
  assert.equal(auth.bearer(key),null)
  assert.deepEqual(auth.keyStatus(user),{scope:'use'})
  const limited = auth.bearer(rotated)
  assert.deepEqual(limited.scopes,['use'])
  const reopened = createAuth({db:auth.db})
  assert.equal(reopened.bearer(rotated).id,user.id)
  auth.key(other,{action:'revoke'})
  assert.ok(limited.active())
  assert.deepEqual(auth.key(user,{action:'revoke',scope:'all'}),{})
  assert.equal(limited.active(),false)
  assert.equal(auth.bearer(rotated),null)
  assert.deepEqual(auth.keyStatus(user),{scope:null})
})

test('at most five active sessions, absolute expiry and live recheck', async t => {
  t.mock.timers.enable({apis:['Date'],now:1000})
  const auth = setup(t)
  const first = auth.session((await auth.signup(account,ip)).cookie)
  let last
  for (let i=0;i<5;i++) last = (await auth.login(account,ip)).cookie
  assert.equal(first.active(),false)
  const current = auth.session(last)
  assert.ok(current.active())
  t.mock.timers.tick(7*86400*1000)
  assert.equal(current.active(),false)
  assert.equal(auth.session(last),null)
})

test('throttles by account across addresses and by IP across accounts, then resets', async t => {
  t.mock.timers.enable({apis:['Date'],now:1000})
  const auth = setup(t)
  for (const operation of ['login','signup']) {
    for (let i=0;i<8;i++)
      await assert.rejects(auth[operation]({username:i%2?'Agent':'agent'},'address-'+i),{status:422})
    await assert.rejects(auth[operation]({username:'AGENT'},'new-address'),{status:429})
    for (let i=0;i<30;i++)
      await assert.rejects(auth[operation]({username:'other'+i},ip),{status:422})
    await assert.rejects(auth[operation]({username:'fresh'},ip),{status:429})
    t.mock.timers.tick(15*60*1000)
    await assert.rejects(auth[operation]({username:'agent'},ip),{status:422})
  }
})
