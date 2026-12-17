# Relay · invite-only pilot

The trial runs on the Mac with a Cloudflare Quick Tunnel for public HTTPS access. It depends on the Mac, Apple Intelligence, the Relay server and the tunnel. A fresh tunnel gets a different public origin. This is a temporary way to test sharing with people outside the machine. No dedicated cloud compute or paid plan has been provisioned.

## First visit

Open the address in `.local/pilot/origin.txt`, choose **Create an account**, and use the code in `.local/pilot/invite.txt`. This is one reusable pilot invitation. Give it only to intended testers through a separate private channel. Each person chooses a unique username and a new password of at least 12 characters. There is no email verification or password recovery in this trial.

Select **New agent**. Choose one of five templates, edit the instructions and use synthetic sample data. The default is private. Unlisted access lets anyone with the URL see the owner's username, description, schema, sample input and sample output. Only authenticated accounts can run it. Switching access generates a new URL. Pause stops new runs. A running request may finish.

The workspace shows your agents, a daily meter and the latest 100 events. Refresh activity to see incoming work. Owners see status and duration for other callers, while only the caller sees their result in history. This separation applies to the product interface. The operator controls the host and database.

## Test a second client

From API credentials in the dashboard create a run-only key. Store it in the client's secret store as AGENT_TOKEN. For deploying, use a run-and-publish key. There is one active key per owner, so creating another revokes the previous one. Signing out leaves API keys active. Revoke explicitly when finished.

Use Node 24 or 26 after `npm ci`. Connect a stdio MCP client to `node /absolute/path/to/relay/src/client/mcp.js`. Set AGENT_ORIGIN to the exact trusted HTTPS origin with no trailing slash and RELAY_HTTPS to 1. Never derive the configured origin from an untrusted share link. Use `inspect_agent` with the full link, then `run_agent` with the version and matching input. Deploy with `deploy_agent` and set visibility explicitly. Keep the same request ID on network retries. Read-only link inspection for unlisted agents works without credentials.

## Operational limits

- 20 executions per account and 200 total per UTC day. Samples and failed dispatches count. At most two active jobs per account, four globally. Input validation precedes dispatch. Output retention is 24 hours. Dispatch records and samples persist.
- Sessions last seven days, with a maximum of five per account. Authentication attempts are throttled by IP and username. Use synthetic data. Cloudflare handles HTTPS traffic. Never use confidential prompts, secrets or real customer inputs.
- SQLite, credentials and the reusable invite are under `.local/pilot/` on internal storage. Keep this directory private. Database contents include plaintext agent definitions and unlisted links. The service has no tool access or outbound agent calls. Treat model output as untrusted.
- For an emergency stop, stop the pilot and tunnel processes. For a new session use `npm run share` with cloudflared installed. Stop the pair with Ctrl+C. The address printed at startup is authoritative while running. Reload the dashboard and recopy links after the origin changes. Set RELAY_TOTAL_LIMIT=0 to stop new executions on restart. Rotate the invite by moving the existing invite file into private internal storage before restarting. This does not remove existing accounts.
- `npm run pilot` is an isolated loopback development database with open signup. Never tunnel that server, the G2 workspace or the fixture service.

## Recovery

Run `npm run backup` on the Mac for a single point-in-time recovery snapshot. It validates SQLite integrity and removes sessions, API keys and past run outputs. Store it privately. The snapshot contains password hashes, agent definitions and published samples. This is a local manual backup and provides no protection against disk loss.

To restore, stop the pilot, preserve the entire current database directory including WAL files, and copy the verified snapshot to a fresh directory as `relay.sqlite` with mode 0600 under `.local/pilot/` (directory mode 0700). Restart with a new invite. Reissue keys. Confirm dashboard access and previews. Review access changes since the backup before sharing any links again. Incomplete jobs become interrupted and are never automatically dispatched a second time.

## Checks

- `APPLE_LIVE=1 npm test` exercises the offline and live model tests, including multi-account access, restart behavior, concurrency and revocation.
- `node scripts/pilot-check.js` exercises the current pilot via public HTTPS. It creates two synthetic accounts, deploys an unlisted issue router, runs it over MCP and revokes its temporary keys and sessions. The test agent and accounts persist. Each check consumes two executions.
- Before widening access, move the service to a persistent domain and managed runtime, decide how inference should run without the Mac, add per-person invites, user recovery and suspension, and test with independent human owners.

## Full-text search

Choose **My agents** for your own deployments or **Public agents** for active, explicitly published agents. Publishing makes the name, slug, description, username, run count and link discoverable. The link exposes the example and its result. Access changes replace the link. Private and unlisted agents remain visible in owner search only.

Use MCP `search_agents` with `{"q":"rel not","scope":"public"}` or GET `/v1/agents?q=rel%20not`. POST `/v1/search` accepts the same JSON parameters. For your own agents, supply a bearer key with use permission and set scope to mine. Use the returned URL with inspect_agent, then run_agent. The G1 and G2 demos have no directory.

All words match by prefix across names, slugs, descriptions and usernames. Search ignores case and folds common Latin accents. The maximum query is 160 characters and 12 words. Blank queries browse newest first. Pages default to 10 results, with limit 1–30 and offset 0–10000. Advance offset by limit when hasMore is true. No model calls are made during search.
