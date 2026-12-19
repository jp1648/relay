# Delivery board

**Current status** · G0 and G1 passed on Node 24 and 26. G2 local build verified with Apple Intelligence. No public deployment or independent human pilot.

| Gate | Owner | State | Evidence to close |
|---|---|---|---|
| G0 · Interface | Lead | Passed | Node harness starts and cleans up an isolated local server |
| G1 · Handoff | Lead + three workers | Passed | Independent HTTP report, CLI demo and restart pass |
| G2 · Live | Lead | Local pass | Bounded live run, second client and recipient assessment |
| G3 · Private trial | Lead | Invite-only trial running, human pilot pending | Isolation, controls and recovery checks |
| G4 · Beta | Lead | Waiting on G3 | Search, privacy transitions and adoption measurement |

## Reproduce

Run `npm test` from the project root. See the [local guide](../README.md) to use the preview and CLI.

## Evidence log

Record one row per integration attempt. Never include credentials, link tokens or raw content.

| Gate | Revision | Command | Mode | Passed / failed / blocked | Intervention and next fix |
|---|---|---|---|---|---|
| G1 | 1 | npm run acceptance | Fixture | 3 passed, 2 failed including parent | Runtime corrected missing-field pointer to /changes. |
| G0–G1 | 1 | npm test | Fixture | 15 passed, 0 failed on each Node version | Two restarts preserved the link and original run ID. |
| G1 | 1 | agent-browser | Local preview | Passed | Sample loaded, schemas expanded and copy confirmed. |

| G2 | 2 | APPLE_LIVE=1 npm test | Mixed | 21 passed, 0 failed | Includes two real model checks and isolated browser API checks. |
| G2 | 2 | npm run live | On device | Five synthetic handoffs | Release note regression caught by independent MCP recipient. Revised template preserves additions and fixes. |
| G2 | 2 | agent-browser | Browser | Passed | Create, copy, fresh run, mobile reload and schema-driven inputs. |

## Scope of evidence

Two local SDK clients under separate test roles and a browser on the same Mac. No paid inference. One local Apple model. The five synthetic tasks exercise the mechanism. Human workflow interviews, measured adoption and private multi-user deployment are outstanding. Keep the workspace on loopback.

## G3 trial

[Operator guide](../docs/pilot.md). The single Mac serves a separate invitation-only workspace over temporary public HTTPS. No dedicated cloud host. 34 tests passed with live adapter enabled. Two separate pilot accounts used the public MCP endpoint for deployment, inspection, execution and replay. The recipient got the correct Account classification and the owner saw no recipient output. Revocation, scoped access and failure handling passed. Browser checks covered local registration, deployment, run, mobile layout, pausing, sign-out, public login and anonymous preview. Restored a verified recovery snapshot in a temporary database and resolved its sample agent. Independent human validation and long-lived hosting remain open.

## Full-text search

SQLite FTS5 covers metadata only. Dashboard tabs, GET /v1/agents, POST /v1/search and the pilot MCP search_agents tool share the same visibility checks. All 42 tests passed with APPLE_LIVE=1. Local browser registration, publishing, owner and public search, and a backfill on copies of both databases were exercised. No existing agent was promoted.

## Relay Runtime 1.0

The [runtime guide](../docs/runtime.md) covers local and publisher-hosted delivery. The three worker lanes implemented signed packaging, Docker isolation and the authenticated execution service. The lead integrated CLI, schemas, MCP, TLS, installation and release checks. This release is independent of the browser pilot.

Run `RELAY_DOCKER=1 npm run test:v1` with both pinned images to exercise the complete runtime suite. Tests cover signature mismatch, archive boundaries, Docker constraints, cancellation, process limits, retries, local CLI, authenticated remote MCP and TLS through a separate process on loopback. No public endpoint, paid provider or external VM is needed for this check. Treat a real off-machine deployment and independent buyer trial as separate release evidence.

## Relay Runtime 1.1

The [tool gateway](../docs/gateway.md) adds signed permission requests, host grants tied to the package digest, and one-at-a-time SDK calls in Python and Node. The operator chooses the file, HTTPS endpoint or model instructions. The test suite covers refused grants, call budgets, policy changes, error privacy, live containers and authenticated replay on loopback. Off-machine hosting remains a separate check.
