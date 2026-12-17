# Agent platform MVP | Implementation plan

Draft 0.2 · December 16, 2026 · [Product requirements](PRD.md)

**First milestone.** Two assistants on different accounts complete one handoff using a real hosted model. The publisher gets a working URL in one call. The recipient inspects it and runs it in two calls. No deployment console, shared credential or new SDK is needed.

**Delivery model.** One engineer, the Codex lead, owns integration and release. Three temporary workers operate under the [swarm instructions](../AGENTS.md). The first build implements only the local handoff below. The remaining operations and production infrastructure describe the beta target.

## 1. Prove the interface first

[assumption] Offer a remote MCP server for connected assistants and an HTTP API for other clients. Both call the same application services. Start with a mock server and the following fixture, then replace the mock with a real execution adapter. All names and URLs here are proposed.

### Publisher calls deploy_agent

```json
{
  "slug": "release-notes",
  "description": "Turn change descriptions into one short release summary.",
  "instructions": "Summarize only the supplied changes in one sentence. Do not invent benefits.",
  "input_schema": {
    "type": "object",
    "properties": {"changes": {"type": "array", "items": {"type": "string"}}},
    "required": ["changes"],
    "additionalProperties": false
  },
  "output_schema": {
    "type": "object",
    "properties": {"summary": {"type": "string"}},
    "required": ["summary"],
    "additionalProperties": false
  },
  "example": {"changes": ["Added CSV export", "Fixed duplicate rows"]},
  "visibility": "unlisted",
  "request_id": "deploy-017"
}
```

### Platform validates and returns

```json
{
  "url": "https://agents.example/s/6pQx9dG41hJ7mK2vW8aT3R",
  "version": 1,
  "visibility": "unlisted",
  "access": "Anyone with this link can preview. Sign in to run.",
  "sample_result": {"summary": "This release adds CSV export and fixes duplicate rows."},
  "status": "ready"
}
```

The assistant passes along only the URL. The recipient calls `inspect_agent({url})` to get the public fields in R4, including the exact input and output schemas above. The recipient supplies fresh input and pins the inspected version.

### Recipient calls run_agent

```json
{
  "url": "https://agents.example/s/6pQx9dG41hJ7mK2vW8aT3R",
  "version": 1,
  "input": {"changes": ["Added dark mode", "Improved keyboard navigation"]},
  "request_id": "sam-042"
}
```

### Platform returns

```json
{
  "run_id": "run_042",
  "version": 1,
  "status": "succeeded",
  "output": {"summary": "This release adds dark mode and improves keyboard navigation."}
}
```

### Beta operation map

| Tool | HTTP under /v1 | Behavior |
|---|---|---|
| deploy_agent | POST /deployments | Create or update by owner and slug. Updates require expected_version. Validate and sample before promotion. |
| share_agent | POST /agents/{id}/sharing | Set visibility or rotate the unlisted link. Return canonical and pinned URLs. |
| inspect_agent | POST /resolve | Resolve a platform URL locally. Never fetch the supplied address. |
| search_agents | GET /agents?q= | Return public, active matches and their URLs. |
| run_agent | POST /runs | Resolve access and version, validate input, reserve allowance and execute. |
| get_status | GET /operations/{id} | Return the caller's deployment or run status and available result. |
| set_agent_state | POST /agents/{id}/state | Owner pauses or resumes an agent. |
| whoami | GET /me | Show account, scopes and remaining allowance. |

Every write carries a request ID. Scope it to account, client and operation. Store a payload digest and enforce uniqueness. Matching retries return the existing operation. Reusing the key with different content returns a conflict. For long operations return a pending response with operation ID and suggested poll delay. Keep IDs stable through completion.

Return structured errors with code, field path when relevant, corrective action, retryability and optional reset time. For example, missing changes returns `invalid_input`, `/changes`, and “Supply a list of change descriptions.” On a version conflict inspect again. Use the same unavailable response for unknown and inaccessible private resources.

## 2. Beta architecture and data

[assumption] One TypeScript app for web, HTTP and MCP, a worker from the same repository, managed Postgres, managed sign-in and one model provider. Use a database-backed job queue initially. This keeps authorization and event tracking consistent. The tradeoff is shared database capacity, so measure queue delay before scaling.

```text
Assistant → MCP or HTTP ─┐
Browser   → Web app ─────┴→ Identity and policy → Registry and sharing
                                              → Operations and quota
                                                       ↓
                                            Durable jobs → Worker
                                                       ↓
                                         Execution adapter → Model
                                                       ↓
                                         Result validation → Events
```

| Persistent records | Invariant |
|---|---|
| accounts, client_grants | Owner authorizes use, deploy and publish independently. No model key reaches a client. |
| agents, agent_versions | Unique owner and slug. Stable identity, immutable releases and one current pointer. Visibility and pause apply to every version. |
| share_links | Opaque random unlisted tokens, stored as digests. Rotation or visibility change revokes earlier tokens. Return a new token on rotation. |
| operations, runs, jobs | One accepted operation per request key. Bind each run to caller, grant and resolved version. |
| quota_reservations, usage_events | Reserve the upper bound atomically across caller and platform before dispatch. Settle actual usage once. |
| run_results, audit_events | Separate short-lived caller results from operational metadata. Never put prompts, outputs, tokens or full unlisted URLs in telemetry. |

**Deployment.** Check grant, visibility and schema limits. Accept a small JSON Schema subset covering objects, scalar fields and arrays of strings. Reject remote references. Run a synthetic sample privately through the same execution path as real calls. Recheck authorization and expected version in the promotion transaction. Commit the new version, URL and publication event together. For idempotent delivery of unlisted URLs, retain an encrypted operation response only during the retry window.

**Execution.** Resolve only internal references. Check the current sharing policy on every call, including pinned URLs. Recheck grants, link validity, pause and remaining reservation at dispatch. Run the model with only version instructions and submitted input. Validate output before success. Never retry an ambiguous provider dispatch automatically. Mark it indeterminate, hold the reservation for reconciliation and show the caller the run ID. Pause stops queued and new work. Already dispatched work may finish.

**Proposed beta defaults [assumption].** Limit each owner to 20 executions per UTC day including deployment samples, two simultaneous calls, 4,000 total input tokens and 1,000 output tokens per call. Wait up to 10 seconds inline, then allow polling until a 60-second execution deadline. Start with a zero global spending ceiling until funded. Stop new dispatches when the next reservation would exceed it. Keep encrypted inputs only until terminal status, results and replay responses for 24 hours, and operational metadata and key tombstones for 30 days. Published sample pairs persist with their version. After result expiry return an expired status without redispatch during the deduplication window. Confirm provider retention terms before pilot data is submitted.

## 3. Delivery order for one engineer

The Codex lead owns the product, integration, tests at release and operational decisions. Worker slots create concurrency on independent files. There is no separate product manager or second engineer. The previous 200-hour estimate is retired. Forecast after observing the first end-to-end build and its review time.

| Gate | Lead | Runtime worker | Client worker | Verifier | Exit |
|---|---|---|---|---|---|
| G0 · Contract | Own [fixture](../swarm/handoff.json), [interface](../swarm/contract.md) and local harness | Review execution boundary | Review client boundary | Derive assertions | Three workers can start without waiting for a server. |
| G1 · Local handoff | Wire HTTP, two test identities and test runner | Persist deployment, validate, run, deduplicate | CLI for three calls and link preview | Write black-box suite independently | Two fresh processes pass only the returned URL between them. Repeat after restart. |
| G2 · Real utility | Configure one provider through an authorized account, bound cost, assess output | Implement live adapter with deadline and limits | Connect one assistant via MCP using same service methods | Repeat with second client and unseen input | Useful live result and failure behavior demonstrated. No manual schema repair. |
| G3 · Private trial | Own grants, production storage and operator controls | Quotas, audit, pause, revocation, expiry | Login, link form, history and controls | Test isolation, concurrent retries and outage recovery | R1–R3, R5–R9 complete for private and unlisted use. No externally accessible deployment before safeguards pass. |
| G4 · Discoverable beta | Review pilot evidence and release | Public visibility and keyword index | Search in browser and client | Verify access transitions and hidden listings | R1–R9 pass. Measure adoption using the [PRD](PRD.md). |

**Critical path.** Freeze three operations → integrate the deterministic handoff → prove usefulness against a real provider → invite independent owners. At G1 and G2 stop expanding scope whenever a human must repair a request. Resolve the first failing step and repeat the same scenario. The browser preview can follow the CLI and must never delay the first agent-to-agent run.

## 4. Release checks

- **G1** requires a clean local start, valid output, denied unauthorized calls, one run per request key and an independent test report. Record the exact command and failure output. Fixtures alone cannot pass G2.
- **G2** requires five pilot workflows reviewed for fit and a live run scored by a recipient. Capture setup time, intervention count, cost and whether the answer could be used unchanged. If fewer than three workflows fit, reassess the runtime before G3.
- **G3** requires a funded spend limit, tested stop switch, provider data handling review, and recovery from worker failure. Race duplicate and distinct keys against the last allowance. Verify stale updates, failed samples, pinned versions, token rotation, revocation during queueing, cross-account isolation and retention expiry. Exercise rollback on staging.
- **G4** requires checking private → unlisted → public → private transitions against every URL, cache and search surface. Record connection, deployment, inspection and run outcomes with pseudonymous IDs, sample flag, version, duration and cost. Exclude samples, internal accounts and self-runs from adoption. Review the first ten independent pairs after seven days and aggregate on day 28.

On suspected exposure or overspend the lead disables dispatch, preserves sanitized evidence, revokes affected access and tests the fix before reopening. Restore a known-good release if necessary. Keep history readable during recovery.
