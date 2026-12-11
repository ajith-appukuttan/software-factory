# Stage 03: Sandbox

> **Phase:** MVP · **Critical path** · **Estimate:** 1.5 weeks · **Depends on:** 01 · **Unblocks:** 04, 06, 08, 10, 13

## Goal

Every session runs its agent and tools in its own locked-down container. The container holds no secrets, can't see other sessions, and reaches the internet only through an allowlist.

## Why

The agent runs code that a model wrote, on content that may come from strangers (web pages, emails, uploads). The sandbox is what makes that safe. Every later stage relies on it.

## Design

See [ARCHITECTURE.md §3.1](../ARCHITECTURE.md#31-where-the-agent-runs-decision): **the agent runs inside the sandbox** (Option A), and model calls go through a **relay** on the host.

```
API server (host)                      Sandbox container (per session)
┌─────────────────────┐   control     ┌──────────────────────────────┐
│ SandboxManager       │◄────────────►│ agent-runner (Node)           │
│  create/stop/gc      │  NDJSON over │  Claude Agent SDK             │
│ RunnerConnection     │  stdio       │  built-in tools → /workspace  │
└─────────┬───────────┘               └──────┬──────────────┬────────┘
          │                                  │ model calls  │ pip/npm/git
┌─────────▼───────────┐                      ▼              ▼
│ Model relay :8790    │◄──────────── relay network    egress proxy ──► allowlist
│ adds API key, budget │
└─────────────────────┘
```

### Container settings

| Setting | Value | Why |
|---|---|---|
| User | `agent` (uid 1000), not root | Limits what a breakout can do |
| Root filesystem | Read-only | Tools can only write to `/workspace` and `/tmp` |
| `/workspace` | Named volume `sf-ws-<sessionId>` | Survives container restarts |
| `/tmp` | tmpfs, 512 MB | Scratch space |
| Memory / CPU / PIDs | 2 GB / 1 CPU / 256 | Stops runaway jobs |
| Capabilities | `--cap-drop=ALL`, `no-new-privileges` | Least privilege |
| Network | Internal network with only the proxy and relay | No direct internet |
| Runtime (prod) | gVisor `runsc` | Kernel isolation |
| Docker socket | Never mounted | Would give host root |

## Steps

### 1. Sandbox image (`sandbox/Dockerfile`)

```dockerfile
FROM node:20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-pip python3-venv \
      libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress \
      pandoc poppler-utils qpdf ffmpeg git curl ca-certificates fonts-dejavu fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

RUN pip3 install --break-system-packages --no-cache-dir \
      pandas numpy matplotlib openpyxl python-docx python-pptx pypdf pdfplumber reportlab \
      playwright \
    && python3 -m playwright install --with-deps chromium

RUN npm i -g docx pptxgenjs

# Agent runner
WORKDIR /opt/runner
COPY runner/package.json runner/pnpm-lock.yaml ./
RUN corepack enable && pnpm i --prod --frozen-lockfile
COPY runner/dist ./dist

RUN useradd -m -u 1000 agent && mkdir -p /workspace && chown agent /workspace
USER agent
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/runner/dist/main.js"]
```

Build: `docker build -t software-factory-sandbox:latest sandbox/`. Keep it under ~3 GB; split a slimmer image without LibreOffice/Chromium later if start time matters.

### 2. Agent runner (`sandbox/runner/src/main.ts`)

A small program that speaks the [runner protocol](../ARCHITECTURE.md#32-runner-protocol) on stdin/stdout and wraps `runAgent` (move `runtime.ts`, `toEvents.ts` and `systemPrompt.ts` into a shared package `packages/agent` so both the CLI and the runner use them).

```ts
const out = (m: RunnerMsg) => process.stdout.write(JSON.stringify(m) + "\n");
const pending = new Map<string, (r: PermissionResult) => void>();

// Every permission check goes to the host. The runner never decides.
const canUseTool: CanUseTool = (tool, input) => new Promise(resolve => {
  const reqId = crypto.randomUUID();
  pending.set(reqId, resolve);
  out({ t: "permission_request", reqId, tool, input });
});

for await (const line of readLines(process.stdin)) {
  const msg = HostMsg.parse(JSON.parse(line));
  if (msg.t === "start") void run(msg);
  if (msg.t === "permission_result") {
    pending.get(msg.reqId)?.(msg.allow ? { behavior: "allow", updatedInput: msg.updatedInput }
                                       : { behavior: "deny", message: msg.message ?? "Denied" });
    pending.delete(msg.reqId);
  }
  if (msg.t === "stop") abort.abort();
  // "message" and "answer" are handled in Stage 04
}

async function run(msg: StartMsg) {
  for await (const ev of runAgent({ prompt: msg.prompt, cwd: "/workspace", canUseTool, resume: msg.resume, signal: abort.signal })) {
    out({ t: "event", event: ev });
  }
  out({ t: "exit", reason: "done" });
}
```

Logs go to **stderr**, never stdout (stdout is the protocol).

### 3. Sandbox manager (`apps/server/src/sandbox/manager.ts`)

```ts
import Docker from "dockerode";
const docker = new Docker();

export async function createSandbox(sessionId: string, relayToken: string) {
  const volume = `sf-ws-${sessionId}`;
  await docker.createVolume({ Name: volume }).catch(ignoreExists);

  const c = await docker.createContainer({
    Image: process.env.SANDBOX_IMAGE,
    name: `sf-sb-${sessionId}`,
    OpenStdin: true, StdinOnce: false, AttachStdin: true, AttachStdout: true, AttachStderr: true,
    Env: [
      `ANTHROPIC_BASE_URL=http://relay:8790`,
      `ANTHROPIC_API_KEY=${relayToken}`,         // a per-session relay token, NOT the real key
      `HTTP_PROXY=http://egress:3128`, `HTTPS_PROXY=http://egress:3128`,
      `NO_PROXY=relay`,
    ],
    HostConfig: {
      Binds: [`${volume}:/workspace`],
      ReadonlyRootfs: true,
      Tmpfs: { "/tmp": "rw,size=512m", "/home/agent": "rw,size=256m" },
      Memory: 2 * 1024 ** 3, NanoCpus: 1e9, PidsLimit: 256,
      CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"],
      NetworkMode: "sf-sandbox-net",
      Runtime: process.env.SANDBOX_RUNTIME || undefined,   // "runsc" in prod
    },
    Labels: { "sf.session": sessionId },
  });
  await c.start();
  return c;
}
```

Also:
- `attach(sessionId)` → a `RunnerConnection` with `send(HostMsg)` and an async iterator of `RunnerMsg` (demultiplex Docker's stdout/stderr stream with `docker.modem.demuxStream`).
- `stop(sessionId)`: stop and remove the container, keep the volume.
- `destroy(sessionId)`: remove the volume too (when a session is deleted).
- `gc()`: every 5 minutes, stop containers idle for 30 minutes (track last activity per session).

### 4. Model relay (`apps/server/src/relay/index.ts`)

A tiny HTTP server on `:8790`, reachable only from `sf-sandbox-net`:

1. Read the `x-api-key` header, which is the per-session relay token. Look up the session; reject if unknown or the session is finished.
2. Check the session's and user's token budget (Stage 16); reject with 429 when over.
3. Forward the request to `https://api.anthropic.com` with the real API key, streaming the response back unchanged.
4. Record usage from the response (`usage.input_tokens`, `usage.output_tokens`) against the session.

Use `undici` streaming so server-sent events pass through without buffering.

### 5. Egress proxy (`sandbox/egress-proxy/`)

Squid in a container, on both `sf-sandbox-net` and the outside network:

```
# squid.conf
acl allowed dstdomain .pypi.org .pythonhosted.org .npmjs.org registry.npmjs.org .github.com .githubusercontent.com
http_access allow CONNECT allowed
http_access allow allowed
http_access deny all
http_port 3128
```

Web pages for research don't go through this proxy: web fetch runs on the host (Stage 11), and the browser tool gets its own policy (Stage 13).

### 6. Docker Compose for local dev

```yaml
services:
  relay:
    build: { context: ., dockerfile: apps/server/Dockerfile.relay }
    env_file: .env
    networks: [sandbox, default]
  egress:
    build: sandbox/egress-proxy
    networks: [sandbox, default]
networks:
  sandbox:
    name: sf-sandbox-net
    internal: true      # no route out except through egress and relay
```

### 7. Switch the CLI and evals to the sandbox

`cli.ts --sandbox` and `evals/run.ts` create a sandbox per task, copy inputs into its volume (`docker cp` or a helper container), and read outputs back the same way.

## Files

- `sandbox/Dockerfile`, `sandbox/runner/*`, `sandbox/egress-proxy/*`
- `packages/agent/*` (runtime moved here)
- `apps/server/src/sandbox/{manager,connection}.ts`
- `apps/server/src/relay/index.ts`
- `docker-compose.yml`

## Tests

| Test | Expect |
|---|---|
| `curl https://example.com` inside the sandbox | Fails (403 from proxy) |
| `pip install requests` inside the sandbox | Works |
| `env` inside the sandbox | No real API key |
| Session A writes `/workspace/secret.txt`; session B looks for it | Not found |
| `touch /etc/x` | Read-only filesystem error |
| Fork bomb `:(){ :|:& };:` | Hits PID limit; host fine |
| Allocate 4 GB in Python | OOM-killed; runner reports error |
| Relay with a wrong token | 401 |
| Evals in the sandbox | Same pass rate as Stage 02 (± noise) |

## Done when

- [ ] All tests in the table pass.
- [ ] A session's container starts in under 3 seconds (image already pulled).
- [ ] Idle containers stop after 30 minutes and restart on the next message with their files intact.

## Risks

- **Slow starts:** keep a small pool of pre-started containers and assign one on session create.
- **Large image:** layer caching in CI; push to a registry; pull on worker boot.
- **gVisor incompatibilities** (Chromium, LibreOffice): test both under `runsc` early; fall back to Kata or Firecracker if needed.
- **Disk growth:** a per-volume size limit (XFS quotas or a periodic `du` check) and cleanup of deleted sessions.

## As built

What changed from the plan above while building it:

- **Relay tokens.** In process mode the relay runs inside the API server with in-memory tokens. In Docker mode
  the relay is its own container (`docker-compose.yml`), so tokens are HMAC-signed with `RELAY_SECRET` and
  expire after 12 hours; the relay verifies them without calling the API server.
- **Runner location.** `sandbox/runner` (package `@sf/runner`). The agent runtime moved to `packages/agent` in
  Stage 02. The image installs the runner with `pnpm deploy` and runs it with tsx (loaded by absolute path).
- **Process driver.** A no-isolation driver with the same protocol and relay, for development and fast tests.
- **Workspace folders.** The runner creates `uploads/`, `outputs/` and `scratch/` on start, because a new volume
  is empty.
- **Relay paths.** Only `POST /v1/messages` (with query strings such as `?beta=true`) and `/count_tokens`.
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` stops the SDK's other traffic.
- **Tests.** The end-to-end tests run the real runner and SDK against a fake model API (`src/test/fakeModel.ts`),
  so they need no key. Container and network tests run against any image given in `SF_DOCKER_TEST_IMAGE`.

## Next

[Stage 04: Server API and event streaming](./04-server-api-and-event-streaming.md)
