import {validatePermissions} from './package.js'
import {randomUUID} from 'node:crypto'
import {contract} from './contracts.js'

export async function remoteAgent(origin,digest,token) {
  const parsed=new URL(origin)
  if (parsed.origin!==origin || !(parsed.protocol==='https:' ||
      (parsed.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(parsed.hostname))))
    throw Error('Use an exact HTTPS origin or HTTP loopback origin with no path.')
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Pin the 64-character digest supplied by the publisher.')
  if (!token || token.length<32) throw Error('Set RELAY_TOKEN to the service credential.')
  async function request(path,data,signal) {
    const deadline=AbortSignal.timeout(75000)
    const response=await fetch(origin+path,{redirect:'error',method:data?'POST':'GET',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:data?JSON.stringify(data):undefined,signal:signal?AbortSignal.any([deadline,signal]):deadline})
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('Relay service returned HTTP '+response.status+'. Check authorization, digest, input or limits.')
    }
    let length=0
    const chunks=[]
    for await (const part of response.body) {
      length+=part.length
      if (length>131072) throw Error('Relay response too large.')
      chunks.push(part)
    }
    const value=JSON.parse(Buffer.concat(chunks).toString())
    if (value.digest!==digest) throw Error('Publisher digest mismatch.')
    return value
  }
  const {name,description,version,input,output,permissions}=await request('/v1/agent')
  const manifest={name,description,version,input,output}
  if(permissions!==undefined) manifest.permissions=validatePermissions(permissions)
  const check=contract(manifest)
  return {manifest,digest,async run(input,{requestId=randomUUID(),signal}={}) {
    check.input(input)
    const result=await request('/v1/runs',{digest,input,request_id:requestId},signal)
    check.output(result.output)
    return result.output
  }}
}
