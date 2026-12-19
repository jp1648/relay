import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {mkdtemp,mkdir,writeFile,rm,symlink,link} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {stringify} from 'yaml'
import {pack,verify,validatePermissions} from '../../src/v1/package.js'

const keys = (type='ed25519') => generateKeyPairSync(type,{
  publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}
})
const {privateKey,publicKey} = keys()
const manifest = {
  format:1,name:'relay-test',version:'1.0.0',runtime:'node',entrypoint:'index.js',
  files:['index.js','node_modules/@org/tool/package.json'],timeoutMs:15000,
  description:'Synthetic test',input:{type:'object'},output:{type:'object'},example:{}
}

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(),'relay-artifact-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(join(dir,'node_modules/@org/tool'),{recursive:true})
  await writeFile(join(dir,manifest.files[1]),'{}')
  await writeFile(join(dir,'index.js'),'hello')
  await writeFile(join(dir,'.env'),'excluded')
  return dir
}

test('explicit files and scoped dependencies round-trip deterministically without hooks or implicit files',async t=>{
  const dir = await workspace(t)
  const a = await pack(dir,privateKey,manifest)
  await writeFile(join(dir,'relay.yaml'),stringify(manifest,{aliasDuplicateObjects:false}))
  const b = await pack(dir,privateKey)
  assert.equal(JSON.stringify(a),JSON.stringify(b))
  const restored = verify(JSON.parse(JSON.stringify(a)),publicKey)
  assert.equal(Buffer.from(restored.files['index.js'],'base64').toString(),'hello')
  assert.deepEqual(Object.keys(restored.files),manifest.files)
  assert.deepEqual(restored.manifest,manifest)
  assert.match(restored.digest,/^[a-f0-9]{64}$/)
  assert.deepEqual(verify({...a, manifest:Object.fromEntries(Object.entries(manifest).reverse())},publicKey),restored)
  const py = {...manifest,runtime:'python',entrypoint:'main.py',files:['main.py']}
  await writeFile(join(dir,'main.py'),'print(1)')
  assert.deepEqual(verify(await pack(dir,privateKey,py), publicKey).manifest,py)
})

test('pinned signer, signature, digest, exact file set and canonical encoding',async t=>{
  const dir = await workspace(t)
  const a = await pack(dir,privateKey,manifest)
  assert.throws(()=>verify(a,keys().publicKey),/signature/)
  assert.throws(()=>verify(a,privateKey),/public key/)
  await assert.rejects(pack(dir,keys('ed448').privateKey,manifest),/Ed25519/)
  assert.throws(()=>verify({...a,publicKey},publicKey),/artifact fields/)
  assert.throws(()=>verify({...a,signature:Buffer.alloc(64).toString('base64')},publicKey),/signature/)
  assert.throws(()=>verify({...a,digest:'0'.repeat(64)},publicKey),/digest/)
  assert.throws(()=>verify({...a,manifest:{...manifest,name:'changed'}},publicKey),/digest/)
  assert.throws(()=>verify({...a,files:{}},publicKey),/file list/)
  assert.throws(()=>verify({...a,files:{...a.files,other:'eA=='}},publicKey),/file list/)
  const replace = body => verify({...a,files:{...a.files,'index.js':body}},publicKey)
  assert.throws(()=>replace('eA=='),/digest/)
  assert.throws(()=>replace('eA'),/base64/)
  assert.throws(()=>replace(Buffer.from(privateKey).toString('base64')),/private key material/)
  assert.throws(()=>replace('A'.repeat(12*1024*1024)),/size limit/)
})

test('revalidate manifests on packing and reading',async t=>{
  const dir = await workspace(t)
  const a = await pack(dir,privateKey,manifest)
  for (const patch of [
    {format:2},{name:'UpperCase'},{version:1},{runtime:'shell'},{entrypoint:'missing'},
    {timeoutMs:-1},{timeoutMs:60001},{description:''},{input:null},{output:[]},{example:'x'},
    {install:'echo'},{files:Array(1025).fill('index.js')},
    ...['.env','a/.git/config','/etc','a/../b','a//b','C:/temp','a\\b','foo.key','id_rsa','CON','x.',
      'relay.yaml','index.js','INDEX.js','index.js/foo','x'.repeat(241)].map(path=>({files:['index.js',path]}))
  ]) {
    const invalid = {...manifest,...patch}
    await assert.rejects(pack(dir,privateKey,invalid),/Invalid Relay package/)
    assert.throws(()=>verify({...a,manifest:invalid},publicKey),/Invalid Relay package/)
  }
  const {description,...missing} = manifest
  await assert.rejects(pack(dir,privateKey,missing),/manifest fields/)
  await writeFile(join(dir,'relay.yaml'),stringify(manifest)+'format: 1\n')
  await assert.rejects(pack(dir,privateKey),/malformed/)
})

test('reject symlinks, hard links, directories and disguised signing keys',async t=>{
  const dir = await workspace(t)
  await symlink('index.js',join(dir,'alias.js'))
  await symlink('node_modules',join(dir,'vendor'))
  await symlink('index.js',join(dir,'relay.yaml'))
  await assert.rejects(pack(dir,privateKey),/links/)
  for (const path of ['alias.js','vendor/@org/tool/package.json','node_modules']) {
    await assert.rejects(pack(dir,privateKey,{...manifest,entrypoint:path,files:[path]}),/links/)
  }
  await writeFile(join(dir,'index.js'),privateKey)
  await assert.rejects(pack(dir,privateKey,manifest),/private key material/)
  await link(join(dir,'index.js'),join(dir,'hard'))
  await assert.rejects(pack(dir,privateKey,manifest),/links/)
})

test('permissions are optional, validated on both boundaries and covered by the signature',async t=>{
  const dir = await workspace(t)
  const read = {name:'feed.read',reason:'Read new posts',maxCalls:1}
  const write = {name:'model.generate',reason:'Summarize each post',maxCalls:31}
  const permissions = [read,write]
  assert.deepEqual(validatePermissions(permissions),permissions)
  const a = await pack(dir,privateKey,{...manifest,permissions})
  assert.deepEqual(verify(a,publicKey).manifest.permissions,permissions)
  assert.throws(()=>verify({...a,manifest},publicKey),/digest/)
  const patch = changes => ({...manifest,permissions:[{...read,...changes},write]})
  assert.throws(()=>verify({...a,manifest:patch({reason:'Something else'})},publicKey),/digest/)
  for (const invalid of [
    null,[],{},[{}],[read,read],[write,read,{...read,name:'other.read'}],
    ...[{extra:true},{maxCalls:0},{maxCalls:33},{maxCalls:1.5},{maxCalls:'2'},
      {reason:''},{reason:'   '},{reason:'a\nb'},{reason:'x'.repeat(257)},
      ...['feed','Feed.read','a..b','a.read_1','a.1b','a.-b','a.'+'b'.repeat(63)].map(name=>({name}))
    ].map(changes=>[{...read,...changes}])
  ]) {
    const altered = {...manifest,permissions:invalid}
    assert.throws(()=>validatePermissions(invalid),/permission/)
    await assert.rejects(pack(dir,privateKey,altered),/permission/)
    assert.throws(()=>verify({...a,manifest:altered},publicKey),/permission/)
  }
})
