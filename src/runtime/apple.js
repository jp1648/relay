import { execFile } from 'node:child_process'
import { mkdir, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const local = fileURLToPath(new URL('../../.local/', import.meta.url))
const source = fileURLToPath(new URL('./Apple.swift', import.meta.url))
const binary = join(local, 'apple-runner')
let compiling

function failure(message, path) {
  return Object.assign(new Error(message), path
    ? { status: 422, code: 'invalid_input', path }
    : { status: 502, code: 'invalid_output' })
}

// Keep prompts off the command line and credentials out of child environments.
function invoke(file, args, timeout, stdin = '', signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      signal, timeout, killSignal: 'SIGKILL', maxBuffer: 65536,
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', TMPDIR: process.env.TMPDIR }
    }, (error, stdout) => error ? reject(error) : resolve(stdout))
    // The child may exit before consuming stdin if the device model is unavailable.
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error) })
    child.stdin.end(stdin)
  })
}

async function compile() {
  const temp = binary + '-' + randomUUID()
  try {
    await mkdir(local, { recursive: true, mode: 0o700 })
    await invoke('/usr/bin/swiftc', ['-parse-as-library', source, '-o', temp], 60000)
    await rename(temp, binary)
  } catch {
    await unlink(temp).catch(() => {})
    compiling = undefined
    throw failure('Apple runner build failed. Check macOS 26 and Swift developer tools.')
  }
}

export async function appleExecute({ instructions, input, output_schema }, {signal}={}) {
  const prompt = JSON.stringify(input)
  if (!instructions?.trim() || Buffer.byteLength(instructions) > 4096)
    throw failure('Supply up to 4096 bytes of instructions.', '/instructions')
  if (!prompt || Buffer.byteLength(prompt) > 8192)
    throw failure('Limit model input to 8192 bytes.', '/input')
  const properties = Object.entries(output_schema.properties)
  if (!properties.length || properties.length > 16 || properties.some(([name]) => Buffer.byteLength(name) > 64))
    throw failure('Use 1–16 output fields with names up to 64 bytes each.', '/output_schema')
  const fields = Object.fromEntries(properties.map(([key, field]) => [key, field.type]))
  const request = JSON.stringify({ instructions, prompt, fields, required: [...new Set(output_schema.required)] })

  await (compiling ??= compile())
  try {
    const stdout = await invoke(binary, [], 30000, request, signal)
    return JSON.parse(stdout)
  } catch (error) {
    if (error.killed) throw failure('Local model exceeded its 30 second deadline.')
    if (error.code === 2) throw failure('Apple Intelligence is unavailable on this Mac.')
    if (error.code === 4) throw failure('Shorten the instructions or input to fit the local model.', '/input')
    throw failure('Local model could not produce a structured result.')
  }
}
