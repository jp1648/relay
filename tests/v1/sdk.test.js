import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'

const clients = {
  node:[process.execPath,'--input-type=module','-e',`
    import {run} from './relay.mjs'
    await run(async (input,callTool) => {
      if (input.invalid) return []
      if (input.parallel) return Promise.all([callTool('feed.read'),callTool('feed.read')])
      const items = await callTool('feed.read')
      return {text:await callTool('model.generate',{items,topic:input.topic})}
    })`],
  python:['python3','-B','-c',`
from relay import run
def handler(data, call_tool):
    if data.get('invalid'):
        return []
    items = call_tool('feed.read')
    return {'text':call_tool('model.generate',{'items':items,'topic':data['topic']})}
run(handler)`]
}

async function interact(runtime,input,respond) {
  const [cmd,...args] = clients[runtime]
  const proc = spawn(cmd,args,{cwd:new URL('../../sdk/',import.meta.url),timeout:4000})
  const closed = once(proc,'close')
  const lines = createInterface({input:proc.stdout})
  let errors = ''
  proc.stderr.on('data',data=>{errors+=data})
  const frames = []
  const send = frame => proc.stdin.write(JSON.stringify(frame)+'\n')
  send(input)
  try {
    for await (const line of lines) {
      const frame = JSON.parse(line)
      frames.push(frame)
      if (frame.type === 'tool' && respond) send(respond(frame))
    }
    const [code,signal] = await closed
    assert.equal(signal,null,errors)
    return {code,frames,errors}
  } finally {
    lines.close()
    if (proc.exitCode === null) proc.kill()
  }
}

for (const runtime of Object.keys(clients)) {
  test(runtime+' handles two interactive calls and exits without waiting for stdin EOF',async()=>{
    const topic = 'Réseau'
    const items = ['one','two']
    const result = await interact(runtime,{topic},({id})=>({id,ok:true,result:id===1?items:'a\nb'}))
    assert.equal(result.code,0,result.errors)
    assert.deepEqual(result.frames,[
      {type:'tool',id:1,name:'feed.read',args:{}},
      {type:'tool',id:2,name:'model.generate',args:{items,topic}},
      {type:'result',output:{text:'a\nb'}}
    ])
  })
  test(runtime+' rejects mismatched IDs, tool failures, malformed replies and non-object outputs',async()=>{
    for (const reply of [{id:2,ok:true,result:{}},{id:1,ok:false},{id:1,ok:true}]) {
      const result = await interact(runtime,{},()=>reply)
      assert.notEqual(result.code,0)
      assert.deepEqual(result.frames.map(frame=>frame.type),['tool'])
    }
    const invalid = await interact(runtime,{invalid:true})
    assert.notEqual(invalid.code,0)
    assert.deepEqual(invalid.frames,[])
  })
}
test('Node rejects pipelining before sending a second frame',async()=>{
  const result = await interact('node',{parallel:true})
  assert.notEqual(result.code,0)
  assert.equal(result.frames.length,1)
  assert.match(result.errors,/Await each/)
})
