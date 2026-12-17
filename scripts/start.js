import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {startServer} from '../src/server.js'
import {token} from './sandbox.js'
import fixture from '../swarm/handoff.json' with {type:'json'}

const dataDir = '.local'
await mkdir(dataDir,{recursive:true,mode:0o700})
const path = dataDir + '/accounts.json'
try {
  await writeFile(path,JSON.stringify({publisher:token(),recipient:token()}),{flag:'wx',mode:0o600})
} catch (e) {
  if (e.code !== 'EEXIST') throw e
}
const credentials = JSON.parse(await readFile(path,'utf8'))
const {origin} = await startServer({...credentials,dataDir,port:43819})
const response = await fetch(origin+'/v1/deployments',{
  method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+credentials.publisher},
  body:JSON.stringify(fixture.deploy)
})
if (!response.ok) throw Error('Example deployment failed')
const {url} = await response.json()
await writeFile(dataDir+'/link.json',JSON.stringify({url}),{mode:0o600})
console.log('Local fixture only. Open this read-only preview on this machine:',url)
