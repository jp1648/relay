# G1 local interface · revision 1

[Fixture](handoff.json) · [Board](board.md)

Use Node 26, ESM, built-ins and loopback with an ephemeral port. This is an offline test of a real HTTP handoff. No paid calls. Substitute the returned URL, IDs and inspected version at runtime. Never use the example hostname as a network destination.

## Lead provides

- Root package with ESM enabled and a server factory in `src/server.js`. CLI and black-box tests use `AGENT_ORIGIN` and local credentials provided at runtime. CLI reads `AGENT_TOKEN`. Acceptance tests receive `PUBLISHER_TOKEN` and `RECIPIENT_TOKEN`. Never include credentials in payloads.
- A test harness that starts a fresh isolated server and passes environment variables to children, restarts with the same data directory and credentials for persistence checks, then cleans up. The lead runs restart checks. Verifier tests use a running server.
- Each POST accepts JSON. Authenticate bearer credentials before calls. Publisher Maya has deploy and publish scopes. Recipient Sam has use only. Inspection by link is anonymous. Responses are synchronous for G1.

| POST route | Runtime method | Fixture request → response | Success |
|---|---|---|---|
| /v1/deployments | deploy_agent | deploy → deployed | 201 |
| /v1/resolve | inspect_agent | object containing url → inspected | 200 |
| /v1/runs | run_agent | run → result | 200 |

## Runtime exports

`src/runtime/index.js` exports `createRuntime({origin, dataDir, execute})` returning a promise for the three methods above. Each takes `(actor, body)` and returns a promise for the response object. Actor is null for anonymous or `{id, scopes}` with string ID and array of scope strings. Use actor ID for owner. Runtime also exports `fixtureExecute({instructions, input, output_schema})` as an async adapter returning output directly. For the release-note test, join changes with " | " in summary. Example prose in the fixture illustrates live output. Reject unsupported fixture tasks explicitly.

Only unlisted creates at version 1 in G1. Generate an unpredictable link under /s/ on the configured origin. Unknown or off-origin links never trigger network calls. Retries reuse the original successful response. Reject changed payloads under the same key. No update or polling in G1.

Throw errors with `status`, `code`, `message` and optional `path`. Lead sends JSON with code, message and optional path. Use 401 unauthenticated, 403 forbidden, 404 unavailable, 409 conflict, 422 invalid_input with JSON pointer, 502 invalid_output. Sanitize unexpected failures as 500 internal_error.

## Client exports

CLI commands follow the [client brief](client.md). Serve optional preview from `src/client/preview.html` via GET /s/{token}. Derive the URL from the current page. Preview is read-only in G1. Move interactive form and browser sign-in to G3. Never ask recipients to paste a token into a web page.
