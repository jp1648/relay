# Independent verifier

Prove that an assistant can use another owner's agent from one shared link. Own only `tests/acceptance/`. Use Node's test runner and fetch against the coordinator's HTTP contract. Work from public interfaces without importing runtime code, inspecting the database or using the publishing client's helpers. Report failures to the coordinator for reassignment.

## Handoff test

1. Start with two independent identities and isolated sessions. Publisher A has publish and deploy permissions. Recipient B has use permission only.
2. A calls `POST /v1/deployments` once with an unlisted release-note agent and a synthetic example. Require a ready URL, version and valid sample.
3. Give B just the URL. B calls `POST /v1/resolve` and obtains the version and input/output schemas. Check that no private instructions or credentials appear.
4. B calls `POST /v1/runs` with the inspected version, a unique request ID and fresh changes. Require a successful run ID, matching version and schema-valid output reflecting the fresh changes. Reject replayed sample content. Record any status polling separately.

## Failure checks

- B cannot deploy. An unauthenticated caller cannot run.
- A malformed URL and an unknown link reveal no deployment details.
- Missing required input yields a field-specific correction.
- Replaying B's identical request returns the same run ID. Changing input under that ID returns a conflict.

## Evidence and release decision

Run the suite first with a deterministic execution fixture behind the real HTTP server. Then repeat the handoff against a configured, budgeted live provider. Compare meaning on live results, without requiring identical phrasing. Record provider evidence with sanitized usage or request identifiers supplied by the coordinator.

Report revision, command, mode, pass/fail/blocked counts, HTTP statuses, elapsed times, run ID and any intervention. Redact tokens, full URLs and content. For failures include a minimal reproduction, expected and actual behavior. Flag missing live access as blocked. A fixture pass alone cannot certify live execution.
