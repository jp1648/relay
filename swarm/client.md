# Client worker

Make it possible for two independently connected assistants to exchange a working capability with one URL. Read the [PRD](../docs/PRD.md), [implementation plan](../docs/implementation-plan.md) and coordinator's current contract before starting.

## Ownership

Write only `src/client/` and `tests/client/`. Use plain JavaScript, Node built-ins and browser APIs. The coordinator owns HTTP routes, authentication, shared fixtures and the contract. Request changes with a failing example. While integration is pending, inject a fixture transport in client tests.

## Deliver in order

1. Build one HTTP client with deploy, inspect and run operations. Send requests only to the configured platform origin. Treat the shared URL as input data. Pin the inspected version and preserve each write's request ID across retries.
2. Expose these operations through `node src/client/cli.js deploy|inspect|run`. Read a single JSON object from stdin. Emit one JSON result on stdout. Return structured errors with corrective actions on stderr and exit nonzero. Keep credentials out of arguments and output.
3. Supply a minimal link page for the coordinator to serve. Show owner, version, description, stored sample and Copy link. Defer editing JSON and explicit execution to G3. Render all returned content as text. Prevent duplicate submissions.

## Acceptance

Run `node --test tests/client/*.test.js`. Verify that deployment returns a usable URL, inspection exposes schemas without private instructions, and a pinned run uses fresh input. Test malformed JSON, inaccessible links, request IDs, untrusted markup and credential redaction. Verify preview alone triggers zero runs.

## Demo handoff

Use Maya's account to deploy the release-note fixture. Pass only its URL to Sam's independently configured client. Inspect, then run with two different changes. Confirm a new summary, matching version and run ID. Give the coordinator the page entry point, exact reproduction commands, test results, transport used and remaining issues. Redact link tokens and credentials. Label fixture-only checks explicitly.
