import {readFile} from 'node:fs/promises'
const role = process.argv[2]
if (!['publisher','recipient'].includes(role)) throw Error('Choose publisher or recipient.')
const accountFile = new URL('../.local/relay/accounts.json',import.meta.url)
process.env.AGENT_TOKEN = JSON.parse(await readFile(accountFile,'utf8'))[role]
process.env.AGENT_ORIGIN = 'http://127.0.0.1:43820'
await import('../src/client/mcp.js')
