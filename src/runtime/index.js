import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'

function fail(status, code, message, path) {
  throw Object.assign(new Error(message), { status, code, ...(path && { path }) })
}

const invalid = (path, message) => fail(422, 'invalid_input', message, path)
const conflict = () => fail(409, 'conflict', 'Check the version, slug and request ID.')
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const text = x => typeof x === 'string' && x.trim().length > 0
const pointer = key => key.replaceAll('~', '~0').replaceAll('/', '~1')

function checkSchema(schema, path) {
  if (schema?.type !== 'object' || !object(schema.properties) ||
      schema.additionalProperties !== false || !Array.isArray(schema.required) ||
      !schema.required.every(k => text(k) && Object.hasOwn(schema.properties, k)) ||
      Object.keys(schema).some(k => !['type','properties','required','additionalProperties'].includes(k))) {
    invalid(path, 'Supply a closed object schema with properties and required fields.')
  }
  for (const [key, field] of Object.entries(schema.properties)) {
    const scalar = ['string','number','boolean'].includes(field?.type)
    const strings = field?.type === 'array' && field.items?.type === 'string' &&
      Object.keys(field.items).length === 1
    if (!text(key) || !(scalar || strings) || Object.keys(field).length !== (strings ? 2 : 1)) {
      invalid(path + '/properties/' + pointer(key), 'Use a scalar or array of strings.')
    }
  }
}

function validate(schema, value, path, reject) {
  if (!object(value)) reject(path, 'Supply an object.')
  for (const key of schema.required) {
    if (!Object.hasOwn(value, key)) reject(path + '/' + pointer(key), 'Supply this required field.')
  }
  for (const [key, item] of Object.entries(value)) {
    const field = path + '/' + pointer(key)
    if (!Object.hasOwn(schema.properties, key)) reject(field, 'Remove this unknown field.')
    const { type } = schema.properties[key]
    if (type === 'array') {
      if (!Array.isArray(item) || !item.every(x => typeof x === 'string')) reject(field, 'Supply an array of strings.')
    } else if (typeof item !== type || (type === 'number' && !Number.isFinite(item))) {
      reject(field, 'Expected type ' + type + '.')
    }
  }
}

export async function fixtureExecute({ instructions, input, output_schema }) {
  if (!text(instructions) || !Array.isArray(input?.changes) ||
      !input.changes.every(x => typeof x === 'string') ||
      output_schema?.properties?.summary?.type !== 'string') {
    invalid('/example', 'Offline mode only supports changes to summary.')
  }
  return { summary: input.changes.join(' | ') }
}

function digest(body) {
  const stable = JSON.stringify(body, (_, x) => object(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x)
  return createHash('sha256').update(stable).digest('hex')
}

export async function createRuntime({ origin, dataDir, execute }) {
  if (typeof execute !== 'function') throw new TypeError('An explicit execution adapter is required.')
  const base = new URL(origin).origin
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const file = join(dataDir, 'runtime.json')
  let state = { agents: [], operations: [] }
  try {
    state = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  // Single local writer. Serialize the replay check, dispatch and atomic snapshot together.
  let tail = Promise.resolve()
  function write(operation, scopes, handler) {
    return async (actor, body) => {
      if (!actor) fail(401, 'unauthenticated', 'Sign in first.')
      if (!scopes.every(scope => actor.scopes.includes(scope))) fail(403, 'forbidden', 'Missing permission.')
      if (!text(body?.request_id)) invalid('/request_id', 'Supply a request ID.')
      const key = JSON.stringify([actor.id, operation, body.request_id])
      const hash = digest(body)
      const task = tail.then(async () => {
        const previous = state.operations.find(x => x.key === key)
        if (previous) {
          if (previous.hash !== hash) conflict()
          return previous.response
        }
        const started = Date.now()
        const { agent, response } = await handler(actor, body)
        const entry = { key, hash, response, started, elapsed_ms: Date.now() - started }
        const next = {
          agents: agent ? [...state.agents, agent] : state.agents,
          operations: [...state.operations, entry]
        }
        const tmp = file + '.' + randomUUID()
        await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
        await rename(tmp, file)
        state = next
        return response
      })
      tail = task.catch(() => {})
      return structuredClone(await task)
    }
  }

  function resolve(url) {
    const agent = state.agents.find(a => a.info.url === url && url.startsWith(base + '/s/'))
    if (!agent) fail(404, 'unavailable', 'Agent unavailable.')
    return agent
  }

  async function invoke(def, input, path) {
    validate(def.input_schema, input, path === '/input' && object(input) ? '' : path, invalid)
    const output = await execute({ instructions: def.instructions, input, output_schema: def.output_schema })
    validate(def.output_schema, output, '/output', () =>
      fail(502, 'invalid_output', 'Execution returned an invalid result.'))
    return output
  }

  const deploy_agent = write('deploy', ['deploy', 'publish'], async (actor, body) => {
    const { slug, instructions, description, visibility, input_schema, output_schema, example } = body
    for (const key of ['slug', 'description', 'instructions']) {
      if (!text(body[key])) invalid('/' + key, 'Supply a nonempty string.')
    }
    if (visibility !== 'unlisted') invalid('/visibility', 'Use unlisted visibility.')
    if (state.agents.some(a => a.info.owner === actor.id && a.slug === slug)) conflict()
    checkSchema(input_schema, '/input_schema')
    checkSchema(output_schema, '/output_schema')
    const sample_result = await invoke(body, example, '/example')
    const url = base + '/s/' + randomBytes(24).toString('base64url')
    const ready = { url, version: 1, visibility, sample_result, status: 'ready' }
    const info = { ...ready, description, input_schema, output_schema, example, owner: actor.id }
    return {
      agent: { slug, instructions, info },
      response: { ...ready, access: 'This link works on this Mac while the server runs. API calls require a recipient credential to run.' }
    }
  })

  const run_agent = write('run', ['use'], async (_, body) => {
    const { info, instructions } = resolve(body.url)
    if (body.version !== info.version) conflict()
    const output = await invoke({ ...info, instructions }, body.input, '/input')
    return { response: { run_id: 'run_' + randomUUID(), version: info.version, status: 'succeeded', output } }
  })

  return { deploy_agent, run_agent, inspect_agent: async (_, body) => structuredClone(resolve(body?.url).info) }
}

export {checkSchema,validate,invalid,digest}
