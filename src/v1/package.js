import { createHash, createPrivateKey, createPublicKey, sign, verify as checkSignature } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseDocument } from 'yaml'

const MAX_BYTES = 8 * 1024 * 1024
const MAX_MANIFEST = 128 * 1024
const fields = ['format','name','version','runtime','entrypoint','files','timeoutMs','description','input','output','example']
const record = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype

function requireValid(ok, reason) {
  if (!ok) throw new Error('Invalid Relay package: ' + reason)
}

function exact(value, keys) {
  return record(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k))
}

// Canonical UTF-8 JSON uses JS string ordering for keys, preserving array order.
function canonical(value, depth = 0) {
  requireValid(depth <= 48, 'excessive nesting')
  if (Array.isArray(value)) return '[' + Array.from(value, v => canonical(v, depth + 1)).join(',') + ']'
  if (record(value)) {
    return '{' + Object.keys(value).sort().map(k => {
      requireValid(!['__proto__','prototype','constructor'].includes(k), 'reserved property')
      return JSON.stringify(k) + ':' + canonical(value[k], depth + 1)
    }).join(',') + '}'
  }
  requireValid(value === null || ['boolean','string'].includes(typeof value) || Number.isFinite(value), 'expected JSON')
  return JSON.stringify(value)
}

function checkPath(path) {
  requireValid(typeof path === 'string' && path.length <= 240 && path.toLowerCase() !== 'relay.yaml', 'file path')
  for (const part of path.split('/')) {
    requireValid(/^[a-zA-Z0-9_@+-][a-zA-Z0-9_.@+-]*$/.test(part) && !part.endsWith('.') &&
      !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])($|\.)/i.test(part) &&
      !/^(id_(rsa|ecdsa|ed25519|dsa)|__proto__|prototype|constructor)$/i.test(part) &&
      !/\.(policy\.json|env|key|pem|p12|pfx|ppk|der|jks|p8|token|relay|sqlite|sqlite-wal|sqlite-shm|db|log)$/i.test(part), 'unsafe file path')
  }
}

// Expand only paths the author chose at init time. The resulting allowlist is
// reviewed and frozen in relay.yaml. pack never discovers new files.
export async function listFiles(root,entry,include=[]) {
  const result=new Set()
  async function add(relative) {
    checkPath(relative)
    let path=root
    for (const part of relative.split('/')) {
      path=join(path,part)
      requireValid(!(await lstat(path)).isSymbolicLink(),'links are not allowed')
    }
    const stat=await lstat(path)
    if (stat.isDirectory()) {
      requireValid(relative!==entry,'entry must be a file')
      for (const part of await readdir(path)) await add(relative+'/'+part)
    } else {
      requireValid(stat.isFile() && stat.nlink===1,'expected a regular file without links')
      result.add(relative)
      requireValid(result.size<=1024,'maximum of 1024 files')
    }
  }
  for(const name of [entry,...include]) await add(name)
  return [...result].sort()
}

export function validatePermissions(value) {
  requireValid(Array.isArray(value) && value.length > 0 && value.length <= 32, 'permissions must list 1–32 tools')
  const names = new Set()
  let total = 0
  for (const permission of value) {
    requireValid(exact(permission,['name','reason','maxCalls']), 'permission fields')
    const {name,reason,maxCalls} = permission
    requireValid(typeof name === 'string' && name.length <= 64 && name.includes('.') &&
      name.split('.').every(part => /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(part)), 'permission name')
    requireValid(!names.has(name), 'duplicate permission')
    names.add(name)
    requireValid(typeof reason === 'string' && reason.trim() && reason.length <= 256 &&
      !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(reason), 'permission reason')
    requireValid(Number.isInteger(maxCalls) && maxCalls >= 1 && maxCalls <= 32, 'permission maxCalls')
    total += maxCalls
  }
  requireValid(total <= 32, 'permission budget exceeds 32 calls')
  return value
}

function checkManifest(m) {
  const hasPermissions = record(m) && Object.hasOwn(m,'permissions')
  requireValid(exact(m, hasPermissions ? [...fields,'permissions'] : fields) && m.format === 1, 'manifest fields or format')
  if (hasPermissions) validatePermissions(m.permissions)
  requireValid(typeof m.name === 'string' && m.name.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(m.name), 'name')
  requireValid(typeof m.version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(m.version), 'version')
  requireValid(['node','python'].includes(m.runtime), 'runtime')
  requireValid(Number.isInteger(m.timeoutMs) && m.timeoutMs >= 1 && m.timeoutMs <= 60000, 'timeoutMs')
  requireValid(typeof m.description === 'string' && m.description.trim(), 'description')
  requireValid(record(m.input) && record(m.output) && record(m.example), 'input, output or example')
  requireValid(Array.isArray(m.files) && m.files.length >= 1 && m.files.length <= 1024 &&
    m.files.includes(m.entrypoint), 'files or entrypoint')
  const seen = new Map()
  for (const name of m.files) {
    checkPath(name)
    let path = ''
    for (const part of name.split('/')) {
      path = path ? path + '/' + part : part
      const key = path.toLowerCase()
      const previous = seen.get(key)
      requireValid(!previous || (previous === path + '/' && path !== name), 'file collision')
      seen.set(key, path === name ? path : path + '/')
    }
  }
}

function rejectSecrets(bytes) {
  requireValid(!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|PuTTY-User-Key-File-|openssh-key-v1\x00/i.test(bytes.toString('latin1')), 'private key material')
  // DER key data may have been renamed. Recognize standard private-key containers.
  if (bytes[0] === 0x30) {
    for (const type of ['pkcs8','sec1','pkcs1']) {
      try { createPrivateKey({key:bytes, format:'der', type}) }
      catch { continue }
      requireValid(false, 'private key material')
    }
  }
}

function decode(value, max) {
  requireValid(typeof value === 'string' && value.length <= Math.ceil(max / 3) * 4, 'base64 or size limit')
  const raw = Buffer.from(value, 'base64')
  requireValid(raw.length <= max && raw.toString('base64') === value, 'base64 or size limit')
  return raw
}

function metadata(source) {
  const json = canonical(source)
  const bytes = Buffer.from(json)
  requireValid(bytes.length <= MAX_MANIFEST, 'manifest too large')
  rejectSecrets(bytes)
  const manifest = JSON.parse(json)
  checkManifest(manifest)
  return {manifest, remaining:MAX_BYTES - bytes.length}
}

function payload(manifest, files) {
  const bytes = Buffer.from(canonical({manifest,files}))
  const digest = createHash('sha256').update(bytes).digest('hex')
  return {bytes,digest}
}

async function readRegular(root, relative, max) {
  let path = root
  for (const part of relative.split('/')) {
    path = join(path, part)
    const stat = await lstat(path)
    requireValid(path === join(root,relative) ? stat.isFile() && stat.nlink === 1 : stat.isDirectory(), 'expected regular files without links')
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    requireValid(stat.isFile() && stat.nlink === 1 && stat.size <= max && await realpath(path) === path, 'file type, link or size limit')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset)
      requireValid(bytesRead > 0, 'file changed while packing')
      offset += bytesRead
    }
    requireValid((await handle.stat()).size === stat.size, 'file changed while packing')
    rejectSecrets(bytes)
    return bytes
  } finally { await handle.close() }
}

async function readManifest(root) {
  const yaml = await readRegular(root,'relay.yaml',MAX_MANIFEST)
  const doc = parseDocument(new TextDecoder('utf-8',{fatal:true}).decode(yaml), {stringKeys:true})
  requireValid(!doc.errors.length && !doc.warnings.length, 'malformed relay.yaml')
  return doc.toJS({maxAliasCount:0})
}

export async function pack(directory, privateKeyPem, manifestOverride) {
  const key = createPrivateKey(privateKeyPem)
  requireValid(key.asymmetricKeyType === 'ed25519', 'expected an Ed25519 private key')
  requireValid((await lstat(resolve(directory))).isDirectory(), 'expected a directory without links')
  const root = await realpath(directory)
  let {manifest,remaining} = metadata(manifestOverride === undefined ? await readManifest(root) : manifestOverride)
  const files = {}
  for (const name of [...manifest.files].sort()) {
    const bytes = await readRegular(root,name,remaining)
    remaining -= bytes.length
    files[name] = bytes.toString('base64')
  }
  const {bytes,digest} = payload(manifest,files)
  return {manifest,files,digest,signature:sign(null,bytes,key).toString('base64')}
}

export function verify(artifact, publicKeyPem) {
  requireValid(exact(artifact,['manifest','files','digest','signature']), 'artifact fields')
  requireValid(/^-----BEGIN PUBLIC KEY-----/.test(publicKeyPem), 'expected a public key PEM')
  const key = createPublicKey(publicKeyPem)
  requireValid(key.asymmetricKeyType === 'ed25519', 'expected an Ed25519 public key')
  let {manifest,remaining} = metadata(artifact.manifest)
  requireValid(exact(artifact.files,manifest.files), 'file list mismatch')
  const files = {}
  for (const name of [...manifest.files].sort()) {
    const value = artifact.files[name]
    const bytes = decode(value,remaining)
    remaining -= bytes.length
    rejectSecrets(bytes)
    files[name] = value
  }
  const {bytes,digest} = payload(manifest,files)
  requireValid(digest === artifact.digest, 'digest mismatch')
  const signature = decode(artifact.signature,64)
  requireValid(signature.length === 64 && checkSignature(null,bytes,key,signature), 'signature mismatch')
  return {manifest,files,digest}
}
