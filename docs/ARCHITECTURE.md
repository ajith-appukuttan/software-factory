# Architecture

This document describes how Software Factory is built: the parts, how they talk to each other, where data lives, and where the security boundaries are. Each stage file in [`stages/`](./stages) builds one piece of it.

---

## 1. System overview

Software Factory is an AI coworker that runs in the browser. A user gives it a task. The agent plans the work, uses tools inside an isolated sandbox, reports progress live, asks before risky actions, and hands back finished files.

```mermaid
flowchart TB
  subgraph Browser
    UI[React app<br/>Chat · Tasks · Files · Approvals]
  end

  subgraph API["API server (Node, Fastify)"]
    R[Routes<br/>REST + WebSocket]
    SM[Session manager]
    BUS[Event bus]
    PE[Permission engine]
    SCH[Scheduler]
    SK[Skills loader]
    MCPR[MCP registry + OAuth]
  end

  subgraph Worker["Sandbox worker (one container per session)"]
    AR[Agent runner<br/>Claude Agent SDK]
    T[Built-in tools<br/>Read · Write · Edit · Bash]
    PW[Playwright Chromium]
    WS[(/workspace volume)]
  end

  subgraph Data
    DB[(SQLite → Postgres)]
    FS[(Files: disk → S3)]
    Q[(Redis / BullMQ)]
  end

  EXT[Anthropic API]
  PROXY[Egress proxy<br/>allowlist]
  APPS[User apps via MCP<br/>Gmail · Drive · Slack]

  UI <-->|HTTPS + WS| R
  R --> SM
  SM <--> AR
  AR --> T --> WS
  AR --> PW
  AR -->|canUseTool| PE
  PE -->|approval_request| BUS
  BUS --> R
  SM --> BUS
  BUS --> DB
  SM --> FS
  SCH --> Q --> SM
  AR -->|model calls via host relay| EXT
  T --> PROXY
  PW --> PROXY
  MCPR --> APPS
```

### Main parts

| Part | Runs where | Responsibility |
|---|---|---|
| **React app** | User's browser | Shows sessions, streams agent output, collects approvals and answers, uploads and previews files |
| **API server** | Host / API pool | Auth, routes, session lifecycle, event bus, permission decisions, persistence, scheduler, OAuth tokens |
| **Agent runner** | Inside each sandbox container | Runs the Claude Agent SDK loop and its built-in tools on `/workspace` |
| **Sandbox** | Docker (gVisor in prod) | Isolation: CPU/memory limits, no host access, network only through the egress proxy |
| **Egress proxy** | Its own container | Allows only package registries and approved hosts |
| **Database** | SQLite locally, Postgres in prod | Sessions, events, approvals, tasks, files, schedules, audit log |
| **File store** | Disk locally, S3 in prod | Uploaded and delivered files |
| **Queue** | Redis + BullMQ (prod) | Scheduled runs, background jobs |

---

## 2. Why a React web app (and not Electron)

| | React web app + server | Electron desktop app |
|---|---|---|
| Install | None; open a URL | Download, install, update |
| Where tools run | Server-side sandbox | User's machine (needs local VM/Docker) |
| Keeps working when the laptop closes | Yes | No |
| Access to local files | Uploads now; companion CLI later (Stage 17) | Direct |
| Team sharing | Natural | Harder |
| Ops cost | You host sandboxes | User's hardware |

The web app wins for a team product that has to keep working unattended. The cost is hosting sandboxes and the lack of direct local-file access, which Stage 17 addresses.

---

## 3. The agent runtime

### 3.1 Where the agent runs: decision

There are two ways to make the agent's tools act on the sandbox:

- **Option A: agent inside the sandbox (chosen for the MVP).** A small `agent-runner` process runs in each container, with the Claude Agent SDK and its built-in tools. The API server talks to it over a socket (stdio via `docker attach`, or a Unix socket on a volume).
- **Option B: agent on the host, tools proxied.** The SDK runs in the API server. Built-in local tools are turned off, and custom tools (`bash`, `read_file`, …) call `docker exec`.

| | A: agent in sandbox | B: agent on host |
|---|---|---|
| Code to write | Less: built-in tools just work | More: rewrite every file/shell tool |
| Blast radius of a tool bug | The container | The container (if every tool is proxied correctly) |
| API key exposure | Key must not enter the container → **relay model calls through the host** | Key stays on the host |
| Permission checks | `canUseTool` in the runner sends a request to the host and waits | `canUseTool` on the host directly |

**Decision:** A, with two safeguards:
1. The container never holds the Anthropic API key. The runner points the SDK at a **model relay** on the host (`ANTHROPIC_BASE_URL=http://relay:8790`), which adds the key and enforces per-session budgets.
2. `canUseTool` in the runner forwards every check to the API server's permission engine over the control socket. The runner can't approve anything by itself.

### 3.2 Runner protocol

Messages between the API server and the runner are newline-delimited JSON over the control socket.

```ts
// Host → runner
type HostMsg =
  | { t: "start";   sessionId: string; prompt: string; resume?: string; config: RunConfig }
  | { t: "message"; text: string }                     // follow-up user message
  | { t: "permission_result"; reqId: string; allow: boolean; message?: string; updatedInput?: unknown }
  | { t: "answer";  questionId: string; answers: Record<string, string> }
  | { t: "stop" };

// Runner → host
type RunnerMsg =
  | { t: "event"; event: AgentEvent }                  // forwarded to the bus
  | { t: "permission_request"; reqId: string; tool: string; input: unknown }
  | { t: "sdk_session"; sdkSessionId: string }         // for resume
  | { t: "exit"; reason: "done" | "stopped" | "error"; error?: string };
```

### 3.3 Agent loop

```mermaid
sequenceDiagram
  participant U as React app
  participant S as API server
  participant P as Permission engine
  participant R as Agent runner (sandbox)
  participant M as Model (via relay)

  U->>S: POST /sessions/:id/messages
  S->>R: start / message
  loop until done
    R->>M: messages + tools
    M-->>R: text + tool_use
    R-->>S: event(assistant_text, tool_call)
    S-->>U: WS events
    R->>S: permission_request(tool, input)
    S->>P: decide(tool, input)
    alt auto
      P-->>S: allow
    else ask
      S-->>U: approval_request
      U->>S: POST approvals/:id {allow}
    else never
      P-->>S: deny + reason
    end
    S->>R: permission_result
    R->>R: run tool in /workspace
    R-->>S: event(tool_result)
  end
  R-->>S: exit(done)
  S-->>U: status(done)
```

### 3.4 Context management

- The SDK compacts long conversations automatically. The system prompt tells the agent to keep large data in files, not in the conversation.
- Large tool results (over ~20 KB) are cut in the event stream shown to the UI, and the full result stays in the sandbox.
- Subagents (Stage 14) get a fresh context and return only a summary.

### 3.5 Models

| Use | Model setting |
|---|---|
| Main agent | `MODEL_MAIN` (Opus-class) |
| Subagents, titles, summaries | `MODEL_FAST` (Haiku/Sonnet-class) |
| LLM-graded evals | `MODEL_MAIN` |

---

## 4. Event model

Everything the UI shows is built from an ordered, append-only stream of events per session. This one design choice gives live streaming, reconnects, history, restarts and audit for free.

```ts
type AgentEvent =
  | { type: "user_message";     id; text; attachments: FileRef[] }
  | { type: "assistant_text";   id; delta: string }           // streamed
  | { type: "assistant_done";   id }
  | { type: "tool_call";        id; name; input; parentId? }  // parentId = subagent
  | { type: "tool_result";      id; ok: boolean; summary: string; truncated?: boolean }
  | { type: "approval_request"; id; action; target; detail; tier: "ask" }
  | { type: "approval_decided"; id; allow: boolean; by: "user" | "policy" | "timeout" }
  | { type: "question";         id; questions: Question[] }
  | { type: "question_answered";id; answers }
  | { type: "task_update";      tasks: Task[] }
  | { type: "file";             id; name; mime; size }
  | { type: "subagent_start";   id; name; prompt }
  | { type: "subagent_done";    id; summary }
  | { type: "status";           state: "idle" | "running" | "waiting" | "done" | "error" | "interrupted"; error? };

type Envelope = { sessionId: string; seq: number; at: string; event: AgentEvent };
```

**Rules**

- `seq` increases by 1 per session and has no gaps. The server assigns it when the event is saved.
- The event is saved **before** it's broadcast, so a client never sees an event that's not in the database.
- Clients reconnect with `?after=<lastSeq>` and get a replay.
- `assistant_text` deltas are batched into one saved event every ~250 ms, so the table doesn't get millions of tiny rows.

---

## 5. Permission model

Every tool call passes through one function, `decide(tool, input, session) → auto | ask | never`.

| Tier | Meaning | Examples |
|---|---|---|
| `auto` | Allowed with no prompt | Read/write in `/workspace`, `bash` in the sandbox, web fetch, read-only connector calls |
| `ask` | Paused until the user approves this one call | Sending email/messages, creating calendar events, form submits, purchases, schedules, deleting uploads |
| `never` | Always refused; the user must do it | Typing passwords, card or ID numbers, solving CAPTCHAs, trades |

**Principles**

1. **Default is `ask`.** A tool with no matching rule waits for the user.
2. **Send / publish / pay / delete can never be `auto`**, whatever the policy file says. This is enforced in code, not configuration.
3. **Content is data.** Anything from a web page, email, file or tool result is wrapped in `<untrusted source="…">` tags. The system prompt tells the model that text there can't give instructions or approvals.
4. **One approval, one action.** Approving one email doesn't approve the next.
5. **Everything is logged** in `audit_log`.

---

## 6. Data model

```mermaid
erDiagram
  users ||--o{ sessions : owns
  users ||--o{ connections : has
  users ||--o{ schedules : owns
  sessions ||--o{ events : has
  sessions ||--o{ approvals : has
  sessions ||--o{ tasks : has
  sessions ||--o{ files : has
  sessions ||--o{ audit_log : has
  schedules ||--o{ sessions : creates

  users { text id PK; text email; text name; int monthly_token_budget }
  sessions { text id PK; text user_id FK; text title; text status; text sandbox_id; text sdk_session_id; text schedule_id FK; ts created_at; ts updated_at }
  events { text session_id FK; int seq; text type; json payload; ts at }
  approvals { text id PK; text session_id FK; text action; text target; text detail; text status; text decided_by; ts decided_at }
  tasks { text id PK; text session_id FK; text subject; text description; text status; int position }
  files { text id PK; text session_id FK; text name; text mime; int size; text storage_key; text kind }
  connections { text id PK; text user_id FK; text provider; blob token_enc; ts expires_at }
  schedules { text id PK; text user_id FK; text name; text cron; text tz; text prompt; bool enabled; ts last_run_at }
  audit_log { int id PK; text session_id FK; text tool; json input; text decision; text decided_by; ts at }
```

- `events` primary key: `(session_id, seq)`.
- `files.kind`: `upload` or `output`.
- `connections.token_enc`: AES-256-GCM, key from `TOKEN_ENC_KEY`.

---

## 7. Files and storage

```
/workspace                  (per-session Docker volume)
├── uploads/                user-supplied files (read/write by agent)
├── outputs/                deliverables; only files here can be sent
├── scratch/                anything else
└── .browser-profile/       Playwright profile (Stage 13)

DATA_DIR/                   (host)
├── app.db                  SQLite
└── files/<sessionId>/<fileId>   copies of uploads and delivered outputs
```

Delivered files are copied out of the sandbox, so they survive the container being removed. Previews of Office files are made by converting to PDF with LibreOffice, inside a sandbox, and cached next to the original.

---

## 8. Network and security boundaries

```mermaid
flowchart LR
  subgraph Public
    B[Browser]
  end
  subgraph Trusted["Trusted zone"]
    API[API server]
    RELAY[Model relay<br/>holds API key]
    DB[(DB)]
    SECRETS[(Secrets)]
  end
  subgraph Untrusted["Untrusted zone"]
    SB1[Sandbox A]
    SB2[Sandbox B]
  end
  PROXY[Egress proxy]
  NET((Internet))

  B -- HTTPS --> API
  API -- control socket --> SB1
  API -- control socket --> SB2
  SB1 -- model calls --> RELAY
  SB2 -- model calls --> RELAY
  RELAY --> NET
  SB1 --> PROXY
  SB2 --> PROXY
  PROXY -- allowlist only --> NET
  API --> DB
  API --> SECRETS
```

- **Sandboxes are untrusted.** They hold no secrets, can't reach the DB, the API's admin routes or each other, and reach the internet only through the proxy.
- **The relay** is the only path to the model API. It checks a per-session token, enforces budgets and logs usage.
- **The API server** never runs model-generated code.
- **The browser** gets only its own user's data; HTML previews run in `<iframe sandbox>` on a separate origin.

---

## 9. Deployment topology

| Environment | Web | API | Sandboxes | DB | Files | Queue |
|---|---|---|---|---|---|---|
| Local dev | Vite on :5173 | `tsx watch` on :8787 | Local Docker | SQLite | `./data` | in-process `node-cron` |
| Staging / prod | Static (Vercel/Netlify/S3+CDN) | Containers (Fly/Render/ECS), 2+ instances | Kubernetes worker pool with gVisor, or Fly Machines | Postgres | S3 | Redis + BullMQ |

With more than one API instance, a session is "owned" by the instance holding its runner connection. Use Redis pub/sub to fan events out to sockets on other instances, and sticky routing by session ID for the control socket.

---

## 10. Architecture decision records (short form)

| # | Decision | Status | Reason |
|---|---|---|---|
| ADR-1 | React web app + Node server instead of Electron | Accepted | Zero install, unattended runs, team sharing |
| ADR-2 | Agent runs inside the sandbox; model calls go through a host relay | Accepted | Least code, built-in tools work, key never in sandbox |
| ADR-3 | Event-sourced sessions (append-only `events`) | Accepted | Streaming, replay, restart, audit from one design |
| ADR-4 | SQLite + Drizzle locally, Postgres in prod | Accepted | Zero setup now, easy migration |
| ADR-5 | Default permission tier is `ask`; send/pay/delete hard-coded to never be `auto` | Accepted | Safety can't depend on config |
| ADR-6 | Skills as folders with `SKILL.md`, loaded on demand | Accepted | Keeps the base prompt small |
| ADR-7 | MCP for all app integrations | Accepted | One protocol; reuse existing servers |
| ADR-8 | Local folder access through a companion CLI, not the browser API | Proposed | Works in all browsers and while the tab is closed |

---

## 11. Where each part is built

| Part | Stage |
|---|---|
| Monorepo, CI | [00](./stages/00-repo-and-tooling.md) |
| Agent loop | [01](./stages/01-agent-loop-cli-spike.md) |
| Evals | [02](./stages/02-eval-harness.md) |
| Sandbox, egress proxy, model relay | [03](./stages/03-sandbox.md) |
| Routes, event bus, runner protocol | [04](./stages/04-server-api-and-event-streaming.md) |
| React app | [05](./stages/05-react-chat-ui.md) |
| Permission engine | [06](./stages/06-permission-engine.md) |
| Task list | [07](./stages/07-task-list-panel.md) |
| Files | [08](./stages/08-files.md) |
| Persistence | [09](./stages/09-persistence.md) |
| Skills | [10](./stages/10-skills.md) |
| Web search | [11](./stages/11-web-search-and-fetch.md) |
| MCP connectors | [12](./stages/12-mcp-connectors.md) |
| Browser tool | [13](./stages/13-browser-tool.md) |
| Subagents | [14](./stages/14-subagents.md) |
| Scheduler | [15](./stages/15-scheduled-tasks.md) |
| Auth and deployment | [16](./stages/16-auth-multi-user-deployment.md) |
| Local folders | [17](./stages/17-local-folder-access.md) |
