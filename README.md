# Relay

Deploy an AI agent, share its URL and run it from another assistant. Relay provides a browser workspace, a REST API and four MCP tools for deployment, full-text search, inspection and execution.

## Package existing agents

[Relay Runtime v1.1](docs/runtime.md) packages Python and Node projects as signed artifacts. Buyers can run a reviewed package in local Docker or call a publisher-hosted instance over HTTPS without receiving the code. The [tool gateway](docs/gateway.md) lets operators approve named file reads, HTTPS requests and on-device model calls for each signed version. Start with `npm ci`, then `npm run relay -- help`. The runtime is a separate CLI and MCP service. The browser pilot below continues to run instruction-based agents.

## Try it locally

Use Node.js 24 or 26. The offline demo simulates execution with synthetic inputs and requires no model or API key.

```sh
git clone https://github.com/jp1648/relay.git
cd relay
npm ci
npm run demo
```

For real inference, use macOS 26 with Swift developer tools and an available Apple Intelligence model. Start the multi-account workspace with `npm run pilot` and open [Relay on localhost](http://127.0.0.1:43822). Create an account, select **New agent**, and test a template. Deployments are private by default. Select **Public** to list an agent in search.

[Read the pilot guide](docs/pilot.md) for account setup, API keys, search, the invite-only HTTPS pilot and recovery. Use synthetic data while evaluating the pilot. Only the invite-only server is designed for external sharing.

## Single-user demo

From this directory, run `npm ci` for a fresh checkout, then `npm start`. Open [Relay](http://127.0.0.1:43820). Requires Node 24 or 26, macOS 26 with Swift developer tools, and an available Apple Intelligence on-device model. No provider credentials are needed.

Choose a template, edit the instructions and sample, and deploy. Relay tests the sample before it returns a local link. Copy it into another client on this Mac and supply new input. The five templates cover release notes, support triage, action items, tone edits and headlines. The template determines the schema. Use MCP for a custom schema.

### Connect a local MCP client

With Relay running, launch the stdio server using `node /absolute/path/to/relay/scripts/mcp.js recipient` to inspect and run. Use `publisher` as the last argument for deployment. The script loads the local role credentials itself. For a client that accepts JSON server entries, an example configuration is

```json
{
  "mcpServers": {
    "relay": {
      "command": "node",
      "args": ["/absolute/path/to/relay/scripts/mcp.js", "recipient"]
    }
  }
}
```

The three tools are `deploy_agent`, `inspect_agent` and `run_agent`. See [sample payloads](swarm/handoff.json). Supply a fresh request ID per write and reuse it on retry. Inspect first and pin the returned version. A single role may see all three tools, but grants are enforced by the service. Local scripts assume a trusted single-user Mac. The browser intentionally has both test roles. Anyone with local access could use the workspace. Do not expose it via a proxy or tunnel.

### Verification and limits

- `npm run live` uses two isolated MCP clients, five synthetic workflows and the real Apple model. Check answers for usefulness separately from schema validity.
- `APPLE_LIVE=1 npm test` includes on-device adapter checks and all offline tests. `npm test` skips two live tests.
- Local state in `.local/relay/` includes role tokens, instructions, sample inputs and stored responses. Keep examples and runs synthetic. Stop with Ctrl+C. Restart on the same port to reuse links.
- The single-writer prototype executes instructions against structured input only. It cannot read a repository, fetch URLs, invoke tools or access other agents. No public hosting or multi-user authentication. Limits are 4096 instruction bytes, 8192 input bytes, 16 output fields, 512 response tokens and 30 seconds per inference. First use builds the Swift helper.

## Deterministic offline demo

Run `npm run demo` with Node 24 or 26. No install, provider account or network service is required. Two CLI identities exchange one URL over loopback. The server restarts twice and the second attempt returns the original run ID. Run `npm test` for all tests and the demo.

### Try a different offline input

Start `npm run fixture` and open the printed URL. The page shows the stored sample and schemas. In a second terminal in this directory run

```sh
node scripts/local.js inspect
echo '{"version":1,"request_id":"try-1","input":{"changes":["Added search","Fixed import"]}}' | node scripts/local.js run
```

Change the request ID for each new input. Repeat with the original request ID and payload to replay a successful run. For a second deployment use

```sh
node -p "JSON.stringify({...require('./swarm/handoff.json').deploy,slug:'notes-2',request_id:'deploy-2'})" | node scripts/local.js deploy
```

Inspect another deployment with `node scripts/local.js inspect URL`. Include its URL as the "url" field in run JSON. The local helper selects a role for convenience. The isolated demo uses separate processes with only their respective credentials. For direct clients see the [HTTP contract](swarm/contract.md).

### Offline limits

The server listens only on 127.0.0.1:43819. The local adapter joins change descriptions with a separator. It does not interpret instructions or call a model. Use synthetic content only. Local credentials, definitions and replay results are saved in .local/ for one server process at a time. Stop with Ctrl+C. Keep the same port and data directory on restart.

[Delivery board](swarm/board.md) · [Implementation plan](docs/implementation-plan.md)
