# Sandbox

Each session's agent runs in its own locked-down container. The container holds no secrets,
can't see other sessions, and reaches only the model relay and a package-registry proxy.
Design: [docs/stages/03-sandbox.md](../docs/stages/03-sandbox.md).

```
API server ──stdin/stdout (NDJSON)──► runner (in container) ──► Agent SDK ──► relay ──► model API
                                                  │                         (holds the key)
                                                  └─ pip / npm / git ──► egress proxy ──► registries only
```

| Part | Where | What it does |
|---|---|---|
| Runner | `sandbox/runner` | Runs the agent; asks the host about every tool call; follow-ups resume the conversation |
| Protocol | `packages/shared/src/runner.ts` | `HostMsg` / `RunnerMsg`, one JSON object per line |
| Drivers | `apps/server/src/sandbox` | `ProcessDriver` (dev, no isolation) and `DockerDriver` (hardened container per session) |
| Manager | `apps/server/src/sandbox/manager.ts` | One sandbox per session, relay tokens, idle shutdown |
| Relay | `apps/server/src/relay` | Swaps per-session tokens for the real key, `/v1/messages` only, streams, counts usage, budgets |
| Images | `sandbox/Dockerfile`, `sandbox/relay/`, `sandbox/egress-proxy/` | Sandbox, relay and egress proxy |

## Container hardening

Non-root user (uid 1000) · read-only root filesystem · `/workspace` volume per session, kept across
restarts · tmpfs `/tmp` and home · all capabilities dropped · `no-new-privileges` · 2 GB memory, no extra
swap · 1 CPU · 256 processes · internal-only network · no Docker socket · gVisor runtime in production
(`SANDBOX_RUNTIME=runsc`).

## Modes

**Development (default):** `SANDBOX_DRIVER=process`. The runner is a child process and the relay runs inside
the API server. Nothing to set up, **but no isolation**: use it only for your own tasks.

**Docker:** `SANDBOX_DRIVER=docker`.

```bash
export RELAY_SECRET=$(openssl rand -base64 32)   # shared by the API server and the relay
docker compose build                              # sandbox, relay and egress images
docker compose up -d relay egress
SANDBOX_DRIVER=docker pnpm --filter @sf/server cli --sandbox "Say hello"
```

In Docker mode the relay is its own container, so tokens are **signed** (HMAC with `RELAY_SECRET`) and expire
after 12 hours, rather than kept in memory. The API server never gives the real key to a sandbox.

## Trying it

```bash
pnpm --filter @sf/server cli --sandbox --uploads ./my-files "Summarise uploads/report.pdf"
```

Outputs are copied to `tmp/cli-outputs/<session>/`.

## Tests

| Command | Covers |
|---|---|
| `pnpm --filter @sf/server test` | Relay, tokens, manager, container settings, and the **real runner + SDK end to end** through the relay to a fake model (no API key) |
| `SF_DOCKER_TEST_IMAGE=software-factory-sandbox:latest pnpm --filter @sf/server test` | Also: the agent in a real container; non-root, no capabilities, read-only root, no real key, process and memory limits, files kept across restarts; internal network reaches only the relay; forged tokens refused |
| `sandbox/test/egress-check.sh` | Registries allowed through the proxy; other hosts and metadata addresses refused; nothing without the proxy |

CI runs all three (`.github/workflows/sandbox.yml`) after building the images.
