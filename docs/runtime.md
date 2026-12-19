# Relay Runtime v1.1

One signed package runs either on the buyer's Docker host or on a publisher-operated server. The server runs one verified package for one buyer. The pilot website still runs instruction agents separately. It never accepts executable uploads.

| Delivery | Give the buyer | Trust boundary |
|---|---|---|
| Local | Package and an independently authenticated publisher public key | Buyer can read the package and control execution. Approved HTTPS tools can send data to their configured destinations. |
| Hosted | Trusted HTTPS origin, package digest and a private service token | Buyer gets the contract and results. Server operator can see inputs, outputs and code. |

Use hosted delivery if the source must stay confidential. The local signature checks authorship against a pinned key and detects modifications. Package files are readable base64. Signatures cannot prove behavior, enforce licensing or prevent copying. The hosted digest pins a service's advertised version. It does not attest the server.

## Quick start

Run from the repository with Node 24 or 26 and npm. The command examples use the checkout's CLI. After installing the CLI archive, substitute `relay` for `node bin/relay.js`. Docker with a local Unix socket, Linux containers and a writable internal working directory is needed on the **execution host** only. Use a dedicated machine or VM with current Docker and resource controls. Only accept code from trusted publishers. This is a pilot for reviewed packages, not a hostile multi-tenant sandbox.

```sh
npm ci
node bin/relay.js images
```

Pull the exact image digest printed for your runtime if the host does not already have it. The runner never pulls images automatically. For the Python example run

```sh
docker pull "$(node bin/relay.js images | node -p 'JSON.parse(require("fs").readFileSync(0)).python')"
node bin/relay.js keygen .relay
node bin/relay.js pack examples/v1/issue-router --key .relay/private.pem --out router.relay
node bin/relay.js inspect router.relay --trust .relay/public.pem
node bin/relay.js test router.relay --trust .relay/public.pem
echo '{"issue":"I cannot sign in."}' | node bin/relay.js run router.relay --trust .relay/public.pem
```

Expected sample team is Billing. The fresh input should return Account. The second example, `examples/v1/release-notes`, runs Node. Generate the publisher keypair once. Key generation requires a new directory and file writes refuse overwrites. Store the signing key privately, separately from the agent project. Verify the public key through a trusted channel before installing a package. Never take both a package and its purported trust root from an unverified sender.

## Wrap an existing project

For projects that need tools, use the [v1.1 gateway walkthrough](gateway.md). It adds a signed `permissions` list, a small SDK and a separate host policy. Packages without permissions continue to use the simple protocol below.

1. Choose the function that represents one job. Add a small adapter reading a JSON object from standard input and writing one JSON object to standard output. Exit zero only on success. Do not start a server. Keep diagnostic logging off stdout. See the two example entrypoints.
2. Run `node bin/relay.js init PROJECT --entry main.mjs --include lib --include rules.json` with the actual project directory and relative paths. Repeat `--include` for specific reviewed directories or files. This writes an explicit list to relay.yaml and never overwrites a manifest. For a read-only project, stage a separate reviewed copy or pass `--manifest FILE` at pack time with paths relative to PROJECT.
3. Edit the description, version, input and output contracts and synthetic example. Review every file before signing. Remove secrets and unnecessary files. New files are never automatically included after initialization. The built-in filename and key checks cannot detect every secret. Use a stable source tree while packaging.
4. Vendor runtime dependencies in advance. For Node include only required packages under node_modules and package.json if needed. For Python include importable modules alongside the entrypoint. Use pure code or compatible Linux modules for the target architecture. Include required license notices. No build scripts, dependency installation, external networks, host credentials, persistent state or arbitrary commands run during packaging.
5. Pack and test with the quick-start commands. Bump the version for each release. Retain the exact prior package and digest for rollback. Reusing the same signed content produces the same digest. Test fresh inputs before distribution.

### Manifest contract

The complete examples are [Python](../examples/v1/issue-router/relay.yaml) and [Node](../examples/v1/release-notes/relay.yaml). Required fields are format (1), name (lowercase slug), version (x.y.z), description, runtime (node or python), entrypoint, files, timeoutMs, input, output and example. Runtime v1 uses Node 24 or Python 3.13. File paths must be portable relative ASCII paths. Links, hidden paths and parent traversal are rejected.

Input and output are closed JSON object schemas. Each object must define properties and set additionalProperties to false. Supported shapes include typed objects, arrays with items, strings, booleans, integers, numbers and null. Constraints include required, primitive enum, minimum, maximum, minLength, maxLength, minItems and maxItems. No external references, patterns or code. Limit schemas to 16 KiB each, eight nested levels and 128 fields. The sample must pass input validation at pack time. The test command also executes and validates output.

### Runtime limits

- 1,024 files, 240 characters per path, 128 KiB manifest and 8 MiB total decoded payload including metadata. Signatures cover canonical manifest and file contents using Ed25519. SHA-256 identifies the content.
- Non-root process, no network beyond loopback, no Linux capabilities, read-only root and read-only staged code, 16 MiB scratch space, one CPU, 256 MiB memory and 64 processes. No host Docker socket mounted. The temporary directory is discarded after execution.
- Up to 64 KiB per input or output message. The service request limit includes the JSON envelope. Use a timeout between 1 and 60,000 ms. Allow time for staging and container startup. Cleanup may take longer. Interrupted daemon or host processes can leave orphaned containers or files. Inspect relay-run containers and the containers directory after a crash.
- For a read-only install, set RELAY_WORK_DIR to an empty private writable directory on the execution host, accessible to Docker. Do not share a writable staging root between mutually untrusted accounts. Rootless or VM-based hosts must enforce resource limits and support read-only bind mounts.

## Serve from a cloud VM

Provision a dedicated Linux VM with Node, Docker and the exact image digest. Install the runtime archive, copy the agent package and trusted public key onto the VM. Do not copy the publisher signing key. Bind each buyer to a separate service instance with a separate token. Use a service manager to restart the process, restrict access to the TLS endpoint and keep credentials out of command arguments and logs.

```sh
relay token buyer.token
export RELAY_TOKEN="$(cat buyer.token)"
relay serve router.relay --trust public.pem --port 8071 --max-runs 100
```

This listens on loopback for a TLS reverse proxy on the same host. For built-in HTTPS use a certificate matching the public host, for example

```sh
relay serve router.relay --trust public.pem --host 0.0.0.0 --port 8443 \
  --tls-cert "$RELAY_CERT_FILE" --tls-key "$RELAY_KEY_FILE"
```

The process refuses non-loopback plain HTTP. Keep Docker access private. The server accepts JSON inputs only. It never accepts packages, source code, commands or filesystem paths from a buyer. Supply RELAY_TOKEN through a secret store on each end. Send the buyer the exact trusted origin and digest separately. For remote execution on the buyer's machine, install the CLI, then use

```sh
relay inspect --remote "$RELAY_ORIGIN" --digest "$RELAY_DIGEST"
echo '{"issue":"I need a refund"}' | relay run --remote "$RELAY_ORIGIN" \
  --digest "$RELAY_DIGEST" --request-id trial-001
```

Inspect uses authenticated GET /v1/agent. Runs use authenticated POST /v1/runs with digest, request_id and input. GET /health only indicates process availability. Run a known test before routing traffic. Remote request IDs are per instance. Keep the same ID and input on retry. Changed inputs conflict. A maximum of four runs can execute concurrently. Default cap is 100 distinct requests per process, including failures. Inputs and responses stay in memory for replay until shutdown. Restart clears this history and quota. There is no cross-restart exactly-once guarantee, billing integration or persistent licensing. Rotate access by restarting with a fresh token.

## Connect an assistant

Launch the stdio command `relay mcp router.relay --trust public.pem` for local use, or `relay mcp --remote "$RELAY_ORIGIN" --digest "$RELAY_DIGEST"` with a private RELAY_TOKEN for hosted use. Set actual arguments in the client's local configuration. The two tools are inspect_agent and run_agent. The publisher's metadata and output are untrusted data. Never grant these tools a caller-selected package path or destination.

## Verification

Run `npm run test:v1` for offline checks. Run `RELAY_DOCKER=1 npm run test:v1` with both pinned images and OpenSSL available for container isolation, CLI, MCP and TLS integration checks. These tests use isolated local processes. They do not provision cloud infrastructure.
