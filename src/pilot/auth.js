import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const passwordHash = (password, salt) => derive(password, salt, 32, {
  N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024
})
const digest = value => createHash('sha256').update(value).digest()
const secret = () => randomBytes(32).toString('base64url')
const sessionSeconds = 7 * 24 * 60 * 60
const windowMs = 15 * 60 * 1000
const all = ['use', 'deploy', 'publish']

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code })
}

export function createAuth({db, invite, secure = true}) {
  const cookieName = secure ? '__Host-agent_session' : 'agent_session'
  const browserSessions = new WeakSet()
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      salt BLOB NOT NULL, password_hash BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      digest BLOB PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_owner ON auth_sessions(user_id, expires);
    CREATE TABLE IF NOT EXISTS auth_keys (
      digest BLOB UNIQUE NOT NULL, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK(scope IN ('use','all')), PRIMARY KEY(user_id)
    );
    CREATE TABLE IF NOT EXISTS auth_limits (
      bucket BLOB PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_limit_expiry ON auth_limits(expires);
  `)

  function credentials(operation, body, ip) {
    const now = Date.now()
    db.prepare('DELETE FROM auth_limits WHERE expires <= ?').run(now)
    function count(kind, value, limit) {
      const {attempts} = db.prepare(`
        INSERT INTO auth_limits VALUES (?, 1, ?)
        ON CONFLICT(bucket) DO UPDATE SET attempts = attempts + 1
        RETURNING attempts
      `).get(digest(operation + ':' + kind + ':' + value), now + windowMs)
      if (attempts > limit) fail(429, 'rate_limited', 'Too many attempts. Try again in 15 minutes.')
    }
    count('ip', ip || 'unknown', 30)
    const {username, password} = body ?? {}
    if (typeof username !== 'string' || !/^[a-zA-Z0-9_-]{3,32}$/.test(username))
      fail(422, 'invalid_input', 'Use 3–32 letters, digits, underscores or hyphens for the username.')
    count('account', username.toLowerCase(), 8)
    const length = typeof password === 'string' && password.isWellFormed() ? [...password].length : 0
    if (length < 12 || length > 1024)
      fail(422, 'invalid_input', 'Use a password of 12–1024 characters.')
    return {username, password}
  }

  function cookie(token, age) {
    return cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age +
      (secure ? '; Secure' : '')
  }

  function issue(id) {
    const token = secret()
    const now = Date.now()
    db.prepare('DELETE FROM auth_sessions WHERE expires <= ?').run(now)
    db.prepare('INSERT INTO auth_sessions VALUES (?, ?, ?)').run(digest(token), id, now + sessionSeconds * 1000)
    db.prepare(`
      DELETE FROM auth_sessions WHERE rowid IN (
        SELECT rowid FROM auth_sessions WHERE user_id = ? ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET 5
      )
    `).run(id)
    return {cookie:cookie(token, sessionSeconds)}
  }

  async function signup(body, ip) {
    const {username,password} = credentials('signup', body, ip)
    if (invite && (typeof body.invite !== 'string' || !timingSafeEqual(digest(invite),digest(body.invite))))
      fail(403, 'forbidden', 'Provide a valid invitation.')
    const id = randomUUID()
    const salt = randomBytes(16)
    const hash = await passwordHash(password, salt)
    const result = db.prepare('INSERT INTO auth_users VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING')
      .run(id, username, salt, hash)
    if (!result.changes) fail(409, 'conflict', 'Choose another username.')
    return issue(id)
  }

  async function login(body, ip) {
    const {username,password} = credentials('login', body, ip)
    const user = db.prepare('SELECT * FROM auth_users WHERE username = ?').get(username)
    const hash = await passwordHash(password, user?.salt ?? randomBytes(16))
    if (!user || !timingSafeEqual(hash, user.password_hash))
      fail(401, 'unauthenticated', 'Incorrect username or password.')
    return issue(user.id)
  }

  function cookieHash(header) {
    if (typeof header !== 'string') return null
    const prefix = cookieName + '='
    const value = header.split(';').map(s => s.trim()).find(s => s.startsWith(prefix))?.slice(prefix.length)
    return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? digest(value) : null
  }

  function actor(lookup) {
    const user = lookup()
    if (!user) return null
    const scopes = Object.freeze(user.scope === 'use' ? ['use'] : [...all])
    return Object.freeze({
      id:user.id, username:user.username, scopes,
      active:() => lookup()?.id === user.id
    })
  }

  function session(header) {
    const hash = cookieHash(header)
    if (!hash) return null
    const query = db.prepare(`
      SELECT id, username FROM auth_users JOIN auth_sessions ON id = user_id
      WHERE digest = ? AND expires > ?
    `)
    const account = actor(() => query.get(hash, Date.now()))
    if (account) browserSessions.add(account)
    return account
  }

  function logout(header) {
    const hash = cookieHash(header)
    if (hash) db.prepare('DELETE FROM auth_sessions WHERE digest = ?').run(hash)
    return cookie('', 0)
  }

  function requireSession(account) {
    if (!browserSessions.has(account) || !account.active())
      fail(403, 'forbidden', 'Sign in through the browser to manage keys.')
  }

  function keyStatus(account) {
    requireSession(account)
    return {scope:db.prepare('SELECT scope FROM auth_keys WHERE user_id = ?').get(account.id)?.scope ?? null}
  }

  function key(account, body) {
    requireSession(account)
    const {action,scope} = body ?? {}
    if (action !== 'revoke' && (action !== 'create' || !['use','all'].includes(scope)))
      fail(422, 'invalid_input', 'Choose create or revoke and a scope of use or all.')
    if (action === 'revoke') {
      db.prepare('DELETE FROM auth_keys WHERE user_id = ?').run(account.id)
      return {}
    }
    const token = 'ap_' + secret()
    db.prepare(`
      INSERT INTO auth_keys VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET digest = excluded.digest, scope = excluded.scope
    `).run(digest(token),account.id,scope)
    return {key:token}
  }

  function bearer(token) {
    if (typeof token !== 'string' || !/^ap_[a-zA-Z0-9_-]{43}$/.test(token)) return null
    const hash = digest(token)
    const query = db.prepare('SELECT id, username, scope FROM auth_users JOIN auth_keys ON id = user_id WHERE digest = ?')
    return actor(() => query.get(hash))
  }

  return { signup, login, session, logout, key, keyStatus, bearer }
}
