import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {startPilot} from '../src/pilot/server.js'
import {appleExecute} from '../src/runtime/apple.js'

process.umask(0o077)
const publish=process.argv.includes('--public')
const root=publish?'.local/pilot':'.local/pilot-dev'
await mkdir(root,{recursive:true,mode:0o700})
let publicOrigin,invite
if (publish) {
  publicOrigin=process.env.RELAY_ORIGIN
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(publicOrigin)) throw Error('Set RELAY_ORIGIN to this pilot tunnel URL.')
  try {
    await writeFile(root+'/invite.txt',randomBytes(20).toString('base64url')+'\n',{flag:'wx',mode:0o600})
  } catch(e) { if(e.code!=='EEXIST') throw e }
  invite=(await readFile(root+'/invite.txt','utf8')).trim()
}
const app=await startPilot({file:root+'/relay.sqlite',port:publish?43821:43822,publicOrigin,invite,
  execute:appleExecute,limit:Number(process.env.RELAY_DAILY_LIMIT??20),globalLimit:Number(process.env.RELAY_TOTAL_LIMIT??200)})
await writeFile(root+'/origin.txt',app.origin+'\n',{mode:0o600})
console.log('Relay pilot',app.origin)
for(const event of ['SIGINT','SIGTERM']) process.once(event,async()=>{await app.close();process.exit(0)})
