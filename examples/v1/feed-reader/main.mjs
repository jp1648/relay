import {run} from './relay.mjs'

await run(async (_,callTool)=>{
  const feed=await callTool('feed.read',{})
  if (!Array.isArray(feed.items)) throw Error('Expected feed items.')
  return {count:feed.items.length}
})
