import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createServer} from 'node:net'
import {once} from 'node:events'

const probe=createServer()
probe.listen(43821,'127.0.0.1')
await once(probe,'listening')
await new Promise(r=>probe.close(r))
const tunnel=spawn('cloudflared',['tunnel','--no-autoupdate','--protocol','http2','--url','http://127.0.0.1:43821','--metrics','127.0.0.1:43823'],{stdio:['ignore','ignore','pipe']})
let pilot,stopping=false
const timer=setTimeout(()=>{console.error('Tunnel startup timed out.');stop(1)},45000)
function stop(code=0) {
  if(stopping)return
  stopping=true
  clearTimeout(timer)
  process.exitCode=code
  tunnel.kill()
  pilot?.kill()
}
for(const event of ['SIGINT','SIGTERM']) process.once(event,()=>stop())
tunnel.on('error',()=>{console.error('Install cloudflared before starting the pilot.');stop(1)})
tunnel.on('exit',()=>stop(1))
for await (const line of createInterface({input:tunnel.stderr})) {
  const url=line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0]
  if(!url || pilot || stopping) continue
  clearTimeout(timer)
  pilot=spawn(process.execPath,['scripts/pilot.js','--public'],{stdio:'inherit',env:{...process.env,RELAY_ORIGIN:url}})
  pilot.once('exit',code=>stop(code??1))
}
