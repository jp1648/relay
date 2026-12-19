import Ajv from 'ajv'
import {runContainer} from './docker.js'

function fail(code,message) {
  throw Object.assign(new Error(message),{code})
}

// The schema is publisher-controlled. Only accept bounded data shapes and
// simple constraints. Do not resolve references or execute custom keywords.
const keywords = new Set(['type','properties','items','required','additionalProperties',
  'minLength','maxLength','minItems','maxItems','minimum','maximum','description','enum'])
export function compile(schema) {
  let remaining=128
  function visit(s,depth) {
    if (!s || typeof s!=='object' || !['object','array','string','number','integer','boolean','null'].includes(s.type)
        || Object.keys(s).some(k=>!keywords.has(k)) || depth>8 || --remaining<0)
      throw Error('Unsupported schema. Use typed objects, arrays and primitives, up to eight levels and 128 fields.')
    if (s.type==='object') {
      if (s.additionalProperties!==false || !s.properties || Array.isArray(s.properties) || typeof s.properties!=='object')
        throw Error('Object schemas require properties and additionalProperties: false.')
      for (const [name,field] of Object.entries(s.properties)) {
        if (['__proto__','prototype','constructor'].includes(name)) throw Error('Reserved property name.')
        visit(field,depth+1)
      }
    }
    if (s.type==='array') visit(s.items,depth+1)
    if (s.enum && (!Array.isArray(s.enum) || s.enum.length>64 || s.enum.some(x=>typeof x==='object')))
      throw Error('Use up to 64 primitive enum values.')
  }
  if (schema?.type!=='object' || Buffer.byteLength(JSON.stringify(schema))>16384)
    throw Error('Expected an object schema up to 16 KiB.')
  visit(schema,0)
  return new Ajv({strict:true,ownProperties:true,verbose:false}).compile(schema)
}
export function contract(manifest) {
  const input=compile(manifest.input), output=compile(manifest.output)
  function check(value,fn,kind) {
    if (value===undefined || Buffer.byteLength(JSON.stringify(value))>65536)
      fail('invalid_'+kind,kind+' must be JSON up to 64 KiB.')
    if (!fn(value)) {
      const err=fn.errors[0]
      fail('invalid_'+kind,kind+' '+(err.instancePath||'/')+' '+err.message)
    }
  }
  if (manifest.example!==undefined) check(manifest.example,input,'input')
  return {
    input:value=>check(value,input,'input'),
    output:value=>check(value,output,'output')
  }
}

export function localExecutor(bundle,begin) {
  const check=contract(bundle.manifest)
  return async (input,options={})=>{
    check.input(input)
    if (bundle.manifest.permissions && !begin)
      fail('permission_denied','This package requires an operator policy. Inspect permissions and supply --policy.')
    const output=await runContainer(bundle,input,{signal:options.signal,callTool:begin?.()})
    check.output(output)
    return output
  }
}
