import {installSearch,searchAgents} from './search.js'
import {randomBytes, randomUUID} from 'node:crypto'
import {checkSchema, validate, invalid, digest} from '../runtime/index.js'

const day = 86400000
const token = () => randomBytes(24).toString('base64url')
const iso = ms => new Date(ms).toISOString()
const fail = (status,code,message) => { throw Object.assign(new Error(message), {status,code}) }
const missing = () => fail(404,'unavailable','Agent unavailable.')
const conflict = message => fail(409,'conflict',message)

function authorize(actor, ...scopes) {
  if (!actor?.active?.()) fail(401,'unauthenticated','Sign in again.')
  if (!scopes.every(scope => actor.scopes.includes(scope))) fail(403,'forbidden','Missing permission.')
  return String(actor.id)
}

function checkText(value,path,max=128) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    invalid(path, 'Supply a nonempty string up to ' + max + ' characters.')
}

function definition(body) {
  const {slug, name = slug, description, instructions, example, input_schema, output_schema,
    visibility = 'private'} = body
  checkText(slug,'/slug')
  checkText(name,'/name')
  checkText(description,'/description',4096)
  checkText(instructions,'/instructions',16384)
  if (!['private','unlisted','public'].includes(visibility)) invalid('/visibility','Choose private, unlisted or public.')
  checkSchema(input_schema,'/input_schema')
  checkSchema(output_schema,'/output_schema')
  validate(input_schema,example,'/example',invalid)
  return {slug, name, description, instructions, example, input_schema, output_schema, visibility}
}

// One store owns all dispatches for a single SQLite database. No transaction spans an await.
export function createStore({db,origin,execute,limit=20,globalLimit=200}) {
  if (typeof execute !== 'function' || ![limit,globalLimit].every(x => Number.isSafeInteger(x) && x >= 0))
    throw new TypeError('An execution adapter and nonnegative integer limits are required.')
  const prefix = new URL(origin).origin + '/s/'
  const inFlight = new Map()
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, username TEXT NOT NULL, slug TEXT NOT NULL,
      name TEXT NOT NULL, token TEXT UNIQUE NOT NULL, visibility TEXT NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0, definition TEXT NOT NULL, UNIQUE(owner,slug)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS operations (
      id TEXT PRIMARY KEY, caller TEXT NOT NULL, agent TEXT NOT NULL, name TEXT NOT NULL,
      slug TEXT NOT NULL, kind TEXT NOT NULL, request TEXT NOT NULL, hash TEXT NOT NULL,
      status TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER, output TEXT,
      UNIQUE(caller,kind,request)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS op_started ON operations(started);
    CREATE INDEX IF NOT EXISTS op_agent ON operations(agent,kind);
    CREATE INDEX IF NOT EXISTS op_expiry ON operations(finished) WHERE output IS NOT NULL;
  `)
  const sql = query => db.prepare(query)
  sql("UPDATE operations SET status='interrupted',finished=? WHERE status='running'").run(Date.now())

  function purge() {
    sql('UPDATE operations SET output=NULL WHERE output IS NOT NULL AND finished<=?').run(Date.now()-day)
  }
  purge()
  const sweep = setInterval(() => {
    if (!db.isOpen) return clearInterval(sweep)
    purge()
  }, 60000)
  sweep.unref()

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = action()
      db.exec('COMMIT')
      return value
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  transaction(()=>installSearch(db))
  function search(actor,body) {
    return searchAgents(db,actor,body,authorize,summary)
  }

  function find(actor,url) {
    if (typeof url !== 'string' || !url.startsWith(prefix) ||
        !/^[\w-]{32}$/.test(url.slice(prefix.length))) missing()
    const row = sql('SELECT * FROM agents WHERE token=?').get(url.slice(prefix.length))
    if (!row || (row.visibility === 'private' && (!actor?.active?.() || row.owner !== String(actor.id)))) missing()
    return row
  }

  function summary(row) {
    const {id,name,visibility,paused} = row
    const {runs} = sql("SELECT count(*) runs FROM operations WHERE agent=? AND kind='run'").get(id)
    return {id,name,url:prefix+row.token,visibility,paused:Boolean(paused),runs}
  }

  function inspect_agent(actor,body) {
    const row = find(actor,body?.url)
    const {description,input_schema,output_schema,example,sample_result} = JSON.parse(row.definition)
    return {name:row.name,owner:row.username,description,input_schema,output_schema,example,sample_result,
      url:body.url,version:1,visibility:row.visibility,paused:Boolean(row.paused),status:row.paused?'paused':'ready'}
  }

  function manage(actor,body) {
    const owner = authorize(actor,'deploy')
    const {id,action} = body ?? {}
    if (typeof id !== 'string') missing()
    const row = sql('SELECT * FROM agents WHERE id=? AND owner=?').get(id,owner)
    if (!row) missing()
    if (action === 'pause' || action === 'resume') {
      sql('UPDATE agents SET paused=? WHERE id=?').run(Number(action === 'pause'),id)
    } else if (['private','unlisted','public','rotate'].includes(action)) {
      const visibility = action === 'rotate' ? row.visibility : action
      if (visibility !== 'private') authorize(actor,'publish')
      if (action === 'rotate' || visibility !== row.visibility)
        sql('UPDATE agents SET visibility=?,token=? WHERE id=?').run(visibility,token(),id)
    } else invalid('/action','Choose pause, resume, rotate, private, unlisted or public.')
    return summary(sql('SELECT * FROM agents WHERE id=?').get(id))
  }

  function usage(caller,now) {
    return sql(`SELECT count(*) total, count(*) FILTER (WHERE caller=?) used
      FROM operations WHERE started>=?`).get(caller,now-now%day)
  }

  function dashboard(actor) {
    const caller = authorize(actor)
    purge()
    const {used} = usage(caller,Date.now())
    const agents = sql('SELECT * FROM agents WHERE owner=? ORDER BY rowid DESC').all(caller).map(summary)
    const rows = sql(`SELECT name,status,started,finished,kind,caller=? own,
        CASE WHEN caller=? THEN output END output
      FROM operations WHERE caller=? OR agent IN (SELECT id FROM agents WHERE owner=?)
      ORDER BY started DESC,rowid DESC LIMIT 100`).all(caller,caller,caller,caller)
    const history = rows.map(({name,status,started,finished,kind,own,output}) => ({
      name,status,createdAt:iso(started),durationMs:Math.max(0,(finished??Date.now())-started),
      kind,own:Boolean(own),...(output && {output:JSON.parse(output)})
    }))
    return {usage:{used,limit},agents,history}
  }

  function response(op,output) {
    if (op.kind === 'run') return {run_id:op.id,version:1,status:'succeeded',output}
    const row = sql('SELECT * FROM agents WHERE id=?').get(op.agent)
    return {...summary(row),version:1,status:row.paused?'paused':'ready',sample_result:output,
      access:row.visibility === 'private' ? 'Only you can use this agent.' : row.visibility === 'public' ? 'Listed in public search. Sign in to run.' : 'Anyone with this link can preview. Sign in to run.'}
  }

  function reserve(actor,op) {
    transaction(() => {
      if (op.kind === 'deploy' && (
        sql('SELECT 1 FROM agents WHERE owner=? AND slug=?').get(op.caller,op.slug) ||
        sql("SELECT 1 FROM operations WHERE caller=? AND slug=? AND kind='deploy' AND status='running'").get(op.caller,op.slug)
      )) conflict('Choose a different slug.')
      const {used,total} = usage(op.caller,op.started)
      if (used >= limit || total >= globalLimit)
        fail(429,'quota_exceeded','Daily allowance reached. Try again at ' + iso(op.started-op.started%day+day))
      const {active} = sql("SELECT count(*) active FROM operations WHERE caller=? AND status='running'").get(op.caller)
      if (active >= 2 || inFlight.size >= 4) fail(429,'busy','Execution slots full. Retry later.')
      authorize(actor)
      sql(`INSERT INTO operations(id,caller,agent,name,slug,kind,request,hash,status,started)
        VALUES(?,?,?,?,?,?,?,?,'running',?)`).run(op.id,op.caller,op.agent,op.name,op.slug,op.kind,op.request,op.hash,op.started)
    })
  }

  async function dispatch(actor,op,def,input) {
    try {
      const output = await execute({instructions:def.instructions,input,output_schema:def.output_schema})
      validate(def.output_schema,output,'/output',() => fail(502,'invalid_output','Invalid execution result.'))
      transaction(() => {
        if (op.kind === 'deploy') {
          authorize(actor)
          const data = JSON.stringify({...def,sample_result:output})
          sql('INSERT INTO agents(id,owner,username,slug,name,token,visibility,definition) VALUES(?,?,?,?,?,?,?,?)')
            .run(op.agent,op.caller,actor.username,op.slug,op.name,token(),def.visibility,data)
        }
        sql("UPDATE operations SET status='succeeded',finished=?,output=? WHERE id=?")
          .run(Date.now(),JSON.stringify(output),op.id)
      })
      return response(op,output)
    } catch (error) {
      sql("UPDATE operations SET status='failed',finished=? WHERE id=? AND status='running'").run(Date.now(),op.id)
      throw error
    }
  }

  async function submit(kind,actor,body) {
    const deploy = kind === 'deploy'
    const caller = authorize(actor,deploy?'deploy':'use')
    if (deploy && ['unlisted','public'].includes(body?.visibility)) authorize(actor,'publish')
    checkText(body?.request_id,'/request_id')
    const request = body.request_id
    const hash = digest(body)
    purge()
    const prior = sql('SELECT * FROM operations WHERE caller=? AND kind=? AND request=?').get(caller,kind,request)
    if (prior) {
      if (prior.hash !== hash) conflict('Request ID already used for different data.')
      if (!deploy) find(actor,body.url)
      if (inFlight.has(prior.id)) return inFlight.get(prior.id)
      if (!prior.output) conflict('Request ' + (prior.status === 'succeeded'?'expired':prior.status) + '. Check history before retrying.')
      return response(prior,JSON.parse(prior.output))
    }

    const row = deploy ? null : find(actor,body.url)
    if (row?.paused) conflict('This agent is paused.')
    if (!deploy && body.version !== 1) conflict('Inspect the current version.')
    const def = deploy ? definition(body) : JSON.parse(row.definition)
    const input = deploy ? def.example : body.input
    if (!deploy) validate(def.input_schema,input,input && typeof input==='object' && !Array.isArray(input)?'':'/input',invalid)
    const op = {id:kind+'_'+randomUUID(),caller,agent:row?.id??randomUUID(),name:def.name,slug:def.slug,
      kind,request,hash,started:Date.now()}
    reserve(actor,op)
    const task = dispatch(actor,op,def,input).finally(() => inFlight.delete(op.id))
    inFlight.set(op.id,task)
    return task
  }

  return {deploy_agent:(actor,body)=>submit('deploy',actor,body),run_agent:(actor,body)=>submit('run',actor,body),
    inspect_agent,manage,dashboard,search}
}
