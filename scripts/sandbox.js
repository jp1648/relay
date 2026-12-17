import {randomBytes} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {startServer} from '../src/server.js'

export const token = () => randomBytes(32).toString('hex')

export async function sandbox(callback, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(),'handoff-'))
  const credentials = {publisher:token(), recipient:token()}
  let server
  try {
    const start = port => startServer({...credentials,dataDir,port,...options})
    server = await start(0)
    async function restart() {
      const port = Number(new URL(server.origin).port)
      await server.close()
      server = await start(port)
    }
    await callback({...credentials, origin:server.origin, restart})
  } finally {
    await server?.close()
    await rm(dataDir,{recursive:true,force:true})
  }
}

export async function child(args,env,body) {
  const proc = spawn(process.execPath,args,{env,stdio:body ? ['pipe','pipe','inherit'] : 'inherit',timeout:30000})
  let output = ''
  if (body) {
    proc.stdout.on('data',data => output += data)
    proc.stdin.end(JSON.stringify(body))
  }
  const [code] = await once(proc,'close')
  if (code !== 0) throw Error('Child process failed: ' + args.join(' '))
  if (body) return JSON.parse(output)
}
