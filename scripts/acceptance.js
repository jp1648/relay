import {sandbox,child} from './sandbox.js'
await sandbox(({origin,publisher,recipient}) =>
  child(['--test','tests/acceptance/*.test.js'],{
    AGENT_ORIGIN:origin,PUBLISHER_TOKEN:publisher,RECIPIENT_TOKEN:recipient
  }))
