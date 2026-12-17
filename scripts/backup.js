import {DatabaseSync,backup} from 'node:sqlite'
import {rename,unlink} from 'node:fs/promises'
process.umask(0o077)
const base='.local/pilot/'
const file=base+'relay.sqlite'
const snapshot=base+'recovery.sqlite'
const temporary=snapshot+'.'+process.pid
const db=new DatabaseSync(file,{readOnly:true})
try {
  await backup(db,temporary)
  const copy=new DatabaseSync(temporary)
  try {
    copy.exec("DELETE FROM auth_sessions; DELETE FROM auth_keys; DELETE FROM auth_limits; UPDATE operations SET output=NULL; VACUUM")
    if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok') throw Error('Snapshot integrity check failed')
    if(copy.prepare('PRAGMA foreign_key_check').all().length) throw Error('Foreign key check failed')
    console.log('Recovery snapshot verified.',copy.prepare('SELECT count(*) AS agents FROM agents').get().agents,'agents.')
  } finally {copy.close()}
  await rename(temporary,snapshot)
} finally {
  db.close()
  await unlink(temporary).catch(()=>{})
}
