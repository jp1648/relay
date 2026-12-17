import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {startServer} from '../src/server.js'
import {appleExecute} from '../src/runtime/apple.js'
import {token} from './sandbox.js'

const dataDir = '.local/relay'
await mkdir(dataDir,{recursive:true,mode:0o700})
const path = dataDir + '/accounts.json'
try {
  await writeFile(path,JSON.stringify({publisher:token(),recipient:token()}),{flag:'wx',mode:0o600})
} catch (e) {
  if (e.code !== 'EEXIST') throw e
}
const credentials = JSON.parse(await readFile(path,'utf8'))
const {origin} = await startServer({...credentials,dataDir,port:43820,
  execute:appleExecute,model:'Apple Intelligence'})
console.log('Relay · Local workspace ·',origin)
