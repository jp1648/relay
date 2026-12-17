# Runtime worker

**Mission.** An assistant deploys a tested definition. A second assistant can inspect its unlisted URL and run it with fresh input, even after a local restart.

**Own** `src/runtime/` and `tests/runtime/` only. Use JavaScript and Node built-ins. The coordinator owns the interface, fixtures, shared files and integration. Read the coordinator's current contract before coding. Flag missing signatures, error codes or identity fields with a failing example. Keep working on independent tests while the coordinator resolves the issue.

## Build order

1. Accept trusted caller context and an injected execution adapter. Use a deterministic adapter for offline tests that derives output from input and counts calls. Keep provider execution explicit and separate. Missing provider configuration must never produce a simulated success.
2. Implement `deploy_agent`. Check permissions and validate the definition. Run the sample through the same validation and execution path as a live request. Publish only after success. Persist the version and opaque unlisted link mapping atomically in a local store.
3. Implement `inspect_agent`. Resolve the platform URL locally and return only allowed metadata, schemas and sample. Never fetch an input URL.
4. Implement `run_agent`. Validate access, version and input before dispatch. Deduplicate by caller, operation and request ID. Validate output. Record run ID, version, status and timing without logging raw content or links.

## Prove completion

Use Node's test runner with an isolated temporary store per test.

- Deploy, reopen storage, inspect as a different caller and run with changed input. Verify the output reflects that change.
- Invalid samples leave no broken release. Unknown links, invalid inputs and unauthorized calls trigger no execution.
- Concurrent identical requests produce one dispatch and one run ID. A changed payload under the same key fails.
- Verify malformed provider output fails clearly and inspection omits instructions.

## Handoff

Send the coordinator changed paths, exported entry point, setup and test commands, observed results, persistence limits and any contract gaps. Explicitly state which adapter ran. Leave transport, public deployment and the final live smoke test to the coordinator.
