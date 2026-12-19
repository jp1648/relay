import {readFileSync} from 'node:fs'
const {changes}=JSON.parse(readFileSync(0,'utf8'))
const notes=[...new Set(changes)].map(text=>'- '+text).join('\n')
console.log(JSON.stringify({notes}))
