# Agent platform | Codex swarm

The single accountable engineer is the Codex lead. The user sets product direction. For implementation tasks use up to three concurrent subagents. Do not recursively delegate. For small changes the lead works alone. Preserve the machine's storage and browser instructions.

## One shared test

Can a second assistant use a newly deployed agent with only the returned URL and fresh task data? Optimize the number of successful handoffs per attempt. Do not expand scope while this path is broken.

## Work assignment

| Slot | Read before implementation | Exclusive writes for G1 |
|---|---|---|
| Lead | [Plan](docs/implementation-plan.md), [contract](swarm/contract.md) | Root, docs, swarm, HTTP server, integration harness and all shared configuration |
| Runtime | [Runtime brief](swarm/runtime.md) | src/runtime/ and tests/runtime/ |
| Client | [Client brief](swarm/client.md) | src/client/ and tests/client/ |
| Verifier | [Verifier brief](swarm/verifier.md) | tests/acceptance/ only |

## Coordination protocol

1. Lead checks the working tree and active gate in [the board](swarm/board.md). Preserve existing edits. Freeze the interface and example before dispatch. The lead owns dependencies and resolves interface changes once for all workers.
2. Spawn one worker per active lane with this instruction, substituting the role and gate.

   > Implement only your assigned gate. Read AGENTS.md, swarm/contract.md, swarm/handoff.json and your role brief. Stay inside your exclusive paths. Work against the fixture while integration proceeds. Send contract blockers with a failing input to the lead. Return changed files, commands, observed results, mode, unresolved risks and the smallest next fix. Do not deploy or change dependencies.

3. Lead builds the common harness while workers implement independently. No worker waits for another worker's code to start. If a shared interface must change, pause affected edits, revise the fixture and notify all affected workers. Never silently invent a second contract.
4. Integrate in order of runtime, client and black-box tests. Lead reviews each diff and runs the combined suite from clean state. The verifier reports defects without patching production code. Send the smallest reproduction to its owner. Re-run the failing case and full suite after repairs.
5. Lead records evidence and open risks on the board. Only the lead advances gates. Release workers when their work is accepted. For later gates reassign only the active lanes with explicit file boundaries and tests. Avoid idle permanent roles.
6. Do not publish externally, incur provider charges or handle real user content as part of a local build. Keep credentials internal and outside the project. Use synthetic data. Report deterministic, live and blocked results separately.
