import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import {images, runContainer} from '../../src/v1/docker.js'

const live = {skip:process.env.RELAY_DOCKER !== '1' && 'Use RELAY_DOCKER=1 for local Docker tests.'}
const b64 = text => Buffer.from(text).toString('base64')
function pack(code, runtime='node', entrypoint=runtime==='node'?'main.mjs':'main.py') {
  return {manifest:{runtime,entrypoint},files:{[entrypoint]:b64(code)}}
}

test('only pinned images, bounded packages and relative paths are accepted',async () => {
  for (const image of Object.values(images)) assert.match(image, /@sha256:[a-f0-9]{64}$/)
  for (const name of ['../other','/absolute','./a','lib//a','nested/../escape','back\\slash','x\0y']) {
    const bundle = pack('')
    bundle.files[name] = b64('payload')
    await assert.rejects(runContainer(bundle,{}), {code:'execution_failed'})
  }
  const large = pack('')
  large.files.data = b64('x'.repeat(8*1024*1024+1))
  await assert.rejects(runContainer(large,{}), {code:'execution_failed'})
  await assert.rejects(runContainer(pack('','other'),{}), {code:'execution_failed'})
  await assert.rejects(runContainer(pack(''),{}, {signal:AbortSignal.abort()}), {code:'execution_failed'})
  await assert.rejects(runContainer(pack(''),{huge:'x'.repeat(65536)}), {code:'execution_failed'})
})

test('Node receives one JSON payload, relative imports and filenames as data',live,async () => {
  const bundle = pack(`
    import { readFileSync } from 'node:fs'
    import { suffix } from './lib/helper.mjs'
    const input = JSON.parse(readFileSync(0,'utf8'))
    console.log(JSON.stringify({msg:input.msg+suffix}))
  `, 'node', '--flag with spaces.mjs')
  bundle.files['lib/helper.mjs'] = b64('export const suffix = " ✓"')
  assert.deepEqual(await runContainer(bundle,{msg:'hello'}),{msg:'hello ✓'})
})

test('Python sees only the staged package, bounded scratch and restricted process environment',live,async () => {
  const bundle = pack(`
import json, os, sys, socket
from pathlib import Path
from helper import number
def writable(path):
    try:
        Path(path).write_text("test")
        return True
    except OSError:
        return False
def read(path):
    return Path(path).read_text().strip()
status = dict(line.split(":",1) for line in read("/proc/self/status").splitlines() if ":" in line)
fs = os.statvfs("/tmp")
result = {
 "number":json.load(sys.stdin)["n"] + number,
 "root": os.geteuid() == 0,
 "caps":int(status["CapEff"],16),
 "privs":int(status["NoNewPrivs"]),
 "interfaces":sorted(n for i,n in socket.if_nameindex()),
 "socket":Path("/var/run/docker.sock").exists(),
 "host":Path("/app/.local").exists(),
 "appWritable":writable("/app/x"), "rootReadonly":bool(os.statvfs("/").f_flag & os.ST_RDONLY),
 "scratch":writable("/tmp/x"), "tmpLimit":fs.f_blocks * fs.f_frsize,
 "memory":int(read("/sys/fs/cgroup/memory.max")),
 "pids":int(read("/sys/fs/cgroup/pids.max")),
 "cpu":read("/sys/fs/cgroup/cpu.max").split()
}
print(json.dumps(result))
  `, 'python')
  bundle.files['helper.py'] = b64('number=2')
  const {cpu,...observed} = await runContainer(bundle,{n:3})
  assert.equal(Number(cpu[0])/Number(cpu[1]),1)
  assert.deepEqual(observed,{number:5,root:false,caps:0,privs:1,interfaces:['lo'],socket:false,host:false,
    appWritable:false,rootReadonly:true,scratch:true,tmpLimit:16*1024*1024,memory:256*1024*1024,pids:64})
})

test('errors suppress stderr and reject ambiguous or oversized output',live,async () => {
  for (const [code,expected] of [
    ['console.error("sensitive-token");process.exit(1)','execution_failed'],
    ['console.log("{} {}")','invalid_output'],
    ['console.log("a".repeat(70000))','invalid_output'],
    ['console.error("b".repeat(70000));console.log("{}")','invalid_output']
  ]) {
    await assert.rejects(runContainer(pack(code),{}), err => {
      assert.equal(err.code,expected)
      assert.doesNotMatch(err.stack + JSON.stringify(err), /sensitive-token/)
      return true
    })
  }
})

function exists(entrypoint) {
  const commands = execFileSync('docker', ['ps','-a','--no-trunc','--filter','name=relay-run-',
    '--format','{{.Command}}'], {encoding:'utf8'})
  return commands.includes(entrypoint)
}

test('timeout and cancellation remove the running container',live,async () => {
  for (const cancel of [false,true]) {
    const entrypoint = randomUUID()+'.mjs'
    const bundle = pack('setInterval(()=>{},10000)','node',entrypoint)
    const controller = new AbortController()
    bundle.manifest.timeoutMs = cancel ? 5000 : 1200
    const done = assert.rejects(runContainer(bundle,{}, {signal:controller.signal}),
      {code:cancel?'execution_failed':'timeout'})
    let observed = false
    for (let i=0; !observed && i<15; i++) {
      await sleep(50)
      observed = exists(entrypoint)
    }
    if (cancel) controller.abort()
    await done
    assert.ok(observed)
    assert.ok(!exists(entrypoint))
  }
})
