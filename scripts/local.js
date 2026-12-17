import {readFile} from 'node:fs/promises'
import {child} from './sandbox.js'
const {publisher,recipient} = JSON.parse(await readFile('.local/accounts.json','utf8'))
const {url} = JSON.parse(await readFile('.local/link.json','utf8'))
const command = process.argv[2]
let body = {url}
if (command !== 'inspect') {
  let raw = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) raw += chunk
  body = JSON.parse(raw)
  if (command === 'run') body.url ??= url
} else if (process.argv[3]) body.url = process.argv[3]
const result = await child(['src/client/cli.js',command],{
  AGENT_ORIGIN:'http://127.0.0.1:43819',
  AGENT_TOKEN:command==='deploy'?publisher:recipient
},body)
console.log(JSON.stringify(result,null,2))
