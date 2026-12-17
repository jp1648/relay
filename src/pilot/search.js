import {invalid} from '../runtime/index.js'

// Separate public statistics keep private terms out of public relevance scores.
// Join by the persistent agent ID, since SQLite can renumber rowids on VACUUM.
export function installSearch(db) {
  for (const table of ['workspace_fts','public_fts']) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue
    const visible=table==='public_fts' ? "visibility='public' AND paused=0" : '1'
    const insert=`INSERT INTO ${table}(agent_id,name,slug,description,username)
      SELECT id,name,slug,json_extract(definition,'$.description'),username FROM agents WHERE ${visible}`
    db.exec(`
      CREATE VIRTUAL TABLE ${table} USING fts5(
        agent_id UNINDEXED, name, slug, description, username,
        tokenize='unicode61 remove_diacritics 2', prefix='2 3'
      );
      ${insert};
      CREATE TRIGGER ${table}_insert AFTER INSERT ON agents BEGIN
        ${insert} AND id=new.id;
      END;
      CREATE TRIGGER ${table}_delete AFTER DELETE ON agents BEGIN
        DELETE FROM ${table} WHERE agent_id=old.id;
      END;
      CREATE TRIGGER ${table}_update AFTER UPDATE OF name,slug,definition,username,visibility,paused ON agents BEGIN
        DELETE FROM ${table} WHERE agent_id=old.id;
        ${insert} AND id=new.id;
      END;
    `)
  }
}

export function searchAgents(db,actor,body,authorize,summary) {
  const {q='',scope='public',limit=10,offset=0}=body ?? {}
  if (!['public','mine'].includes(scope)) invalid('/scope','Choose public or mine.')
  const owner=scope==='mine' ? authorize(actor,'use') : null
  if (typeof q!=='string' || q.length>160) invalid('/q','Enter up to 160 characters.')
  if (!Number.isInteger(limit) || limit<1 || limit>30) invalid('/limit','Choose a page size from 1 to 30.')
  if (!Number.isInteger(offset) || offset<0 || offset>10000) invalid('/offset','Choose an offset from 0 to 10000.')

  // Treat input as words, never as user-authored MATCH syntax.
  const words=q.normalize('NFC').match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []
  if (words.length>12) invalid('/q','Enter up to 12 words.')
  if (!words.length && q.trim()) return {agents:[],hasMore:false}
  const table=scope==='mine' ? 'workspace_fts' : 'public_fts'
  const where=scope==='mine' ? 'a.owner=?' : "a.visibility='public' AND a.paused=0"
  const params=scope==='mine' ? [owner] : []
  let join='',match='',order=''
  if (words.length) {
    join=`JOIN ${table} ON ${table}.agent_id=a.id`
    match=`AND ${table} MATCH ?`
    order=`bm25(${table},0,10,4,2,1),`
    params.push(words.map(w=>'"'+w+'"*').join(' AND '))
  }
  const rows=db.prepare(`SELECT a.id,a.name,a.slug,a.username,a.token,a.visibility,a.paused,
    json_extract(a.definition,'$.description') AS description
    FROM agents a ${join} WHERE ${where} ${match}
    ORDER BY ${order} a.rowid DESC LIMIT ? OFFSET ?`).all(...params,limit+1,offset)
  return {
    agents:rows.slice(0,limit).map(row=>({...summary(row),owner:row.username,slug:row.slug,description:row.description})),
    hasMore:rows.length>limit
  }
}
