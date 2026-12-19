import {configureGateway} from './gateway.js'
import {open} from 'node:fs/promises'
import {verify} from './package.js'
import {localExecutor} from './contracts.js'

export async function readSmall(path,limit=131072) {
  if (!path) throw Error('Missing file argument. See relay help.')
  const handle=await open(path,'r')
  try {
    const stat=await handle.stat()
    if (!stat.isFile() || stat.size>limit) throw Error('Expected a regular file within the size limit.')
    const bytes=await handle.readFile()
    if (bytes.length>limit) throw Error('Input too large.')
    return new TextDecoder('utf8',{fatal:true}).decode(bytes)
  } finally { await handle.close() }
}

export async function loadAgent(path,trust,options={}) {
  if (!trust) throw Error('Pin the publisher public key with --trust.')
  const data=JSON.parse(await readSmall(path,12*1024*1024))
  const bundle=verify(data,await readSmall(trust,4096))
  const begin=options.policy?await configureGateway(bundle,options.policy,options):undefined
  return {bundle,manifest:bundle.manifest,digest:bundle.digest,run:localExecutor(bundle,begin)}
}
