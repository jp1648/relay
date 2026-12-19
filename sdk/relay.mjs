import { createInterface } from 'node:readline'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const send = message => process.stdout.write(JSON.stringify(message) + '\n')

// Reserve stdout for protocol frames. Write diagnostics to stderr.
export async function run(handler) {
  const reader = createInterface({input:process.stdin, crlfDelay:Infinity, terminal:false})
  const lines = reader[Symbol.asyncIterator]()
  let id = 0, pending = false, finished = false

  async function read() {
    const {value,done} = await lines.next()
    if (done) throw new Error('Relay input closed unexpectedly')
    return JSON.parse(value)
  }

  async function callTool(name, args = {}) {
    if (finished || pending) throw new Error('Await each Relay tool call before continuing')
    if (typeof name !== 'string' || !name || !object(args)) throw new Error('Invalid Relay tool arguments')
    pending = true
    try {
      send({type:'tool',id:++id,name,args})
      const reply = await read()
      if (reply?.id !== id || reply.ok !== true || !Object.hasOwn(reply,'result'))
        throw new Error('Relay tool call failed or received an invalid reply')
      return reply.result
    } finally {
      pending = false
    }
  }

  try {
    const output = await handler(await read(),callTool)
    if (pending || !object(output)) throw new Error('Await all tool calls and return an output object')
    send({type:'result',output})
  } finally {
    finished = true
    reader.close()
  }
}
