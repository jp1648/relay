# Agent platform MVP | Product requirements

Draft 0.2 · December 16, 2026 · [Implementation plan](implementation-plan.md)

## 1. Release promise

**Give one agent a useful task it can package. Give a second agent only the resulting URL. Can the second agent use the capability correctly on its first try?**

An authorized agent can deploy a working agent, share one stable link and get a structured result from someone else's agent. Owners connect once, decide what their agents may publish or use and can inspect or stop activity. The beta is free within limits.

## 2. Problem and evidence

A publishing agent may have a useful set of instructions but no server, deployment account or way to describe its inputs. A receiving agent may get a project link and still need a human to install dependencies, interpret a README or exchange credentials.

The product brief prioritizes deploying, sharing and using agents, leaves hosting open and asks for monitoring. The friction above is a working hypothesis. We have no observed sessions or usage baseline yet. Before building a directory, test whether a link alone gets two independent agents working together.

## 3. Who needs what

| Actor | Situation | Successful outcome |
|---|---|---|
| Publishing assistant | A developer asks it to share a repeatable workflow | Returns a tested URL without asking the developer to provision infrastructure |
| Consuming assistant | A teammate gives it the URL in another client | Finds the input contract, runs the agent and uses the output without custom integration |
| Owner | Delegates publishing or execution to an assistant | Sets limits once, sees which version ran and can revoke access |
| Human recipient | Wants to check the result before adopting it | Opens the same link, tries a sample and copies the result |

## 4. First market and product bet

[assumption] Start with developers using tool-enabled assistants for repeatable text and JSON work. A release-note writer, issue classifier and meeting action extractor make useful pilot cases because recipients can check outputs against familiar examples.

**Proposed scope.** Host single-step agents defined by instructions, typed inputs and outputs, and a sample. Supply the model and runtime. This eliminates server setup but excludes workflows requiring custom dependencies, live data, persistent memory or external actions. Keep the runtime behind one execution interface. If pilot teams mainly need existing code, revisit this decision before building a second deployment method.

## 5. What the experience should feel like

**Maya tells her assistant** “Turn our release-note format into an agent. Test it and give me a link I can send to Sam.”

1. The assistant derives instructions and fields, creates synthetic sample data and calls `deploy_agent` with unlisted visibility. The platform validates the definition and runs the sample before making it available.
2. Maya gets a link such as `https://agents.example/s/6pQx9dG41hJ7mK2vW8aT3R`, the sample output and a short explanation of who can use it. Sharing means returning the link. Sending it anywhere is a separate action.
3. Sam gives his connected assistant that URL and two change descriptions. It calls `inspect_agent`, reads the schema, then calls `run_agent` with the inspected version and the changes. It receives a summary and a run ID. Neither party shares a key.
4. Maya sees a successful external run against version 1. Sam can retrieve his result. Maya cannot read Sam's changes or output.

**First-time connection.** An owner signs in, connects one client and grants use, deploy and optional publishing permissions. Show the account name, scopes and remaining allowance in a connection check. A disconnected recipient can preview a shared page and example, then sign in and return to the same form. No per-agent installation.

**One URL, two views.** A browser sees owner, description, example, version, availability, Run and Copy link. A connected agent gets a machine-readable contract from the same identifier. The versioned link preserves reproducibility while the main link tracks the latest healthy release.

## 6. How we will judge the beta

[assumption] Proposed targets for the first 28 days. Baselines are unknown. Recruit 10 publisher–recipient pairs across at least two clients. Report counts alongside rates and separate assisted sessions, fixtures and internal accounts. Collect a full seven days of follow-up for each deployment in the primary metric.

| Measure | Definition and decision |
|---|---|
| **Cross-owner adoption** | At least 6 of the first 10 distinct pilot publishers have a shared agent successfully run by another owner's connected agent within seven days of first shareable deployment. Below six, inspect handoff failures before adding discovery features. |
| Deployment effort | At least 8 of 10 connected publishers get a working link within five minutes of the task prompt without human repair. Record initial connection time separately. |
| Link usability | At least 8 of 10 connected recipients get a schema-valid result within two minutes of receiving the link and task, without opening docs. Count abandoned attempts. |
| Actual usefulness | At least 7 of 10 recipients judge the result usable without rewriting. Ask after the first attempt. Missing responses count separately and do not count as yes. |
| Repeat demand | At least 4 of 10 recipient owners initiate another successful non-sample run on a later day within seven days. Exclude retries. |
| Guardrails | Zero confirmed unauthorized disclosures or budget overruns. Suspend affected access on either event. Review provider cost per successful external run weekly, including failed and sample costs. |

## 7. Release requirements

**First working build.** One connected publisher deploys an unlisted agent. Another account inspects and runs it with fresh input. This exercises the core of R1–R5. The remaining controls below are beta requirements. The [build plan](implementation-plan.md) sequences them after the handoff works. The [Codex lead](../AGENTS.md) owns every release decision and assigns temporary workers to specific tests and implementation tasks.

| ID | Need | Acceptance test |
|---|---|---|
| R1 | Connect once | A client can confirm identity and scopes. A use-only grant cannot deploy. Revocation blocks the next request. |
| R2 | Deploy in one tool call | A valid definition returns a live URL, version, visibility and sample result. An invalid field returns its path and a correction. A failed sample leaves the previous release intact. |
| R3 | Control sharing | Default to private. An authorized publisher may request unlisted or public during deploy, or change access later with one call. Unlisted links contain an opaque random segment and never appear in search. Rotating one invalidates the old link, including pinned forms. |
| R4 | Inspect and discover | Resolve a URL to owner, version, description, schemas, sample, availability and usage limits. Search public agents by keyword through the client or website. Never expose private instructions in metadata. |
| R5 | Invoke directly | One run call returns validated JSON, version and run ID, or a recoverable status. A repeated request with the same key returns the same run. Invalid inputs incur no model usage. |
| R6 | Update safely | Redeploy with the current version as a precondition. Concurrent stale edits fail clearly. Pinned versions keep working subject to current access. Pause blocks new runs across versions. |
| R7 | Try in a browser | A recipient can inspect a shared example, edit generated input fields, run after login and copy JSON or the link. Show actionable timeout, quota and paused states. |
| R8 | Monitor and stop | Owners see deployments, current visibility, version, counts, status, latency, usage and error category. Callers see their own history and recent results. Owners can pause, resume and revoke a client. Operators can suspend abusive accounts. |
| R9 | Stay within free limits | Enforce account and global allowances before model dispatch, including samples. Return remaining allowance or reset time. Concurrent requests cannot overspend. |

## 8. Boundaries

Defer payments, credits, bidding, social feeds, ratings and forking until repeat use is visible. Defer repository builds, arbitrary code, external endpoints, files and tool access until a pilot case justifies their cost. Connected assistants can call published agents directly. Hosted agents cannot recursively invoke others in this release.

## 9. Dependencies and failure modes

- **Client compatibility.** Prove deployment and consumption across two clients before investing in additional SDKs. Provide the same operations over HTTP.
- **Private data.** Public metadata and samples must be safe to share. Preview what will be visible, use synthetic examples and keep instructions free of secrets. A model could reveal its instructions in output. Explain this limitation during authoring.
- **Untrusted outputs.** Treat descriptions and results as data. The platform grants no tools, credentials or access to previous runs to the hosted model. Receiving clients retain their own approval policies.
- **Free compute abuse.** Require a caller account for live inference, charge usage to that account's allowance and keep a global stop switch. A preview uses a stored example.
- **Misleading success.** Schema validation checks shape. Pilot recipients judge whether the answer is useful.

## 10. Decisions to validate

| Decision | Evidence and owner |
|---|---|
| Can the first release support instruction-only agents? | The lead reviews five real workflows before implementation. If fewer than three fit, prototype an existing-agent connector before committing to hosting. |
| Is connection too difficult? | The lead observes five fresh setups. If two or more require coaching, simplify connection before expanding the pilot. |
| What can we afford to give away? | The lead measures sample and live run costs on pilot tasks. Owner sets a funded daily ceiling before opening access. |

**First test.** Hand two connected assistants the release-note scenario above in separate accounts. Give the recipient only the link and new input. Record every moment a person must intervene.
