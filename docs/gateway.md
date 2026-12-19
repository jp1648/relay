# Relay v1.1 tool gateway

A signed agent can ask its execution host for a named tool. The operator decides which requests to allow and which resource each name means. Docker runs the agent without network access. Relay performs approved calls on the host and returns their JSON results to the agent.

## Try a single file read

Start in a fresh checkout with the [runtime prerequisites](runtime.md), dependencies and pinned Node container image installed. Keep the working directory on encrypted local storage. The commands create a new private key in a fresh `.relay` directory. Keep that directory out of shared artifacts. Review the sample source and manifest before signing.

```sh
node bin/relay.js keygen .relay
cp -R examples/v1/feed-reader .relay/reader
node bin/relay.js sdk .relay/reader --runtime node
node bin/relay.js pack .relay/reader --key .relay/private.pem --out .relay/reader.relay
node bin/relay.js policy .relay/reader.relay --trust .relay/public.pem --out .relay/reader.policy.json
printf '%s\n' '{"items":["one"]}' > .relay/feed.json
```

The SDK command copies `relay.mjs` into the agent before signing. The generated policy pins the verified package digest and starts with empty grants. Keep the digest unchanged. In `.relay/reader.policy.json`, replace only the empty object after `"grants"` with this value.

```json
{
  "feed.read": {
    "mode": "allow",
    "maxCalls": 1,
    "tool": {"type": "json", "path": "feed.json"}
  }
}
```

Run the packaged example. The agent can read the single synthetic feed once per run. Expect `{"count":1}`. Add a second item to `.relay/feed.json` and test again to check that the host supplies the data at execution time.

```sh
node bin/relay.js test .relay/reader.relay --trust .relay/public.pem --policy .relay/reader.policy.json
```

## Choose when to allow calls

The manifest declares each permission’s `name`, `reason` and `maxCalls`. The total requested budget across all tools is at most 32 calls per run. Each grant must match a declared name and allow between one and the requested number of calls. Omit a grant to deny access. A grant never transfers automatically to a new package digest.

- **allow** executes matching requests automatically. The allowance resets each run, so set separate service quotas for recurring costs.
- **prompt** asks on every call. Use an interactive terminal with `test` or `run --input FILE`. Entering `yes` approves the tool scope without displaying argument values. Use a narrow schema and a trusted operation whenever the values matter.
- **Unattended use** requires an allow-only policy. Pass `--policy FILE` to the local `serve` or `mcp` process. For hosted execution, the server operator controls policy. Remote clients cannot grant permissions.

Relay accepts one tool call at a time. Tool arguments are JSON objects. The gateway limits input and output to 48 KiB each and waits up to 15 seconds per invocation. The overall agent deadline also applies, including time spent approving requests. A timeout cannot undo an external action.

## Bind host resources

Each grant includes exactly one `tool`. An optional sibling `input` schema constrains the arguments. HTTPS grants require it. Use typed object schemas with `additionalProperties: false` and explicitly list allowed properties.

| Tool | Operator configuration | Behavior |
|---|---|---|
| JSON | `{"type":"json","path":"feed.json"}` | Reads a regular JSON file relative to the policy directory. Pass exactly `{}`. Absolute paths, traversal and symlinks are rejected. |
| HTTPS | `{"type":"https","url":"https://example.invalid/lookup","tokenEnv":"LOOKUP_TOKEN"}` | Sends a JSON POST directly to the fixed endpoint. The optional environment variable supplies a bearer token on the host. No URL credentials, redirects or proxy forwarding. Requires a successful JSON response. |
| Model | `{"type":"model","instructions":"Summarize the supplied text."}` | Uses the host Apple model with fixed instructions and returns `{"text":"..."}`. Requires a supported Mac, macOS 26, Swift developer tools and an available Apple Intelligence model. Model context limits can be lower than the gateway limit. |

For example, a grant for a separately declared `catalog.lookup` tool could use the following value. Replace the placeholder URL with a trusted endpoint and set the named variable in the operator process before starting Relay.

```json
{
  "mode": "allow",
  "maxCalls": 1,
  "input": {
    "type": "object",
    "properties": {"sku": {"type": "string", "maxLength": 32}},
    "required": ["sku"],
    "additionalProperties": false
  },
  "tool": {"type": "https", "url": "https://example.invalid/lookup", "tokenEnv": "LOOKUP_TOKEN"}
}
```

## Trust and revocation

Review the package, its publisher key and all grants together. An agent can include tool results in its output or send them to another approved tool. Even locally executed agents can transmit data through an HTTPS grant. Trust the destination and restrict credentials to the intended operation. Keep credentials out of packages, samples, URLs and policies. Treat model output and endpoint responses as untrusted data.

Keep the policy in an operator-controlled directory. Use a regular file owned by the running user, at most 64 KiB, with one hard link, no symlink and no group or other write permission. Prefer mode `0600`.

To revoke a tool, remove its grant and save the policy. Relay compares policy contents to its startup snapshot before dispatch, including after a prompt. Missing or changed policy blocks further calls while the change remains in place. Restart long-lived services to load the revised grants or changed credentials. For immediate containment, stop the service and revoke external credentials at their provider. Already dispatched requests may complete.

A rejected configuration returns `invalid_policy`. A missing grant, denied prompt, mismatched arguments or changed policy can yield `permission_denied`. Exhausting the allowance gives `tool_limit`. For `tool_failed`, check the host resource, response size and deadline without logging secrets.

## Adapt an existing agent

Copy the SDK with `relay sdk PROJECT --runtime node` or `relay sdk PROJECT --runtime python`. Include the generated file and your adapter in the signed manifest. See the [permission declaration](../examples/v1/feed-reader/relay.yaml) and [Node adapter](../examples/v1/feed-reader/main.mjs). For Python, use a synchronous handler.

```python
from relay import run

def count_items(data, call_tool):
    feed = call_tool("feed.read", {})
    return {"count": len(feed["items"])}

run(count_items)
```

Replace direct external calls with named tool calls. Keep ordinary computation in your existing modules. Reserve stdout for the SDK and return a JSON object matching the output schema. A denied or failed call ends the run. For each gateway attempt the CLI emits a JSON event on stderr with a run identifier, package digest, declared tool name or `undeclared`, status and elapsed milliseconds. This stream excludes arguments and results. Decide independently where to retain those events.

A hosted retry with the same request ID and input can still return a previously completed result after policy removal. Restart the service to clear in-memory results. Use idempotent endpoints for any writes because service restarts and new request IDs can repeat work.
