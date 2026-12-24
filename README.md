# Software Factory

An AI coworker in the browser: describe a task, and an agent plans it, works through it with real tools
in a sandbox, asks before risky steps, and hands back finished files.

- **Plan:** [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
- **Architecture and stage-by-stage docs:** [docs/](docs/README.md)

## Status

| Stage | State |
|---|---|
| 00 Repo and tooling | ✅ Done |
| 01 Agent loop CLI spike | ✅ Code and unit tests done; needs a live run with an API key |
| 02 Eval harness | ✅ 10 tasks with checks validated against golden outputs; needs a live baseline run |
| 03 Sandbox | ✅ Runner, relay, process and Docker drivers, images; container and network tests pass locally, image builds run in CI |
| 04 Server API and event streaming | ✅ REST + WebSocket API, event bus with replay, sessions, questions; tested end to end |
| 05 React chat UI | ✅ Sessions, live work log, questions, plan and files panel, mobile layout; browser-tested |
| 06 Permission engine and approval cards | ✅ Every tool call checked; approvals in the UI and terminal; audit log; red-team evals |
| 07 Task list panel | ✅ The agent's plan, live in the Plan panel and header; tracked from the SDK's task tools |
| 08 Files: uploads, delivery, preview | ✅ Attach files, agent sends files back, previews (incl. Office via LibreOffice), downloads |
| 09 Persistence | ✅ Tasks, history, files and the approval log kept in SQLite; restart recovery with Resume; automatic task names |
| 10 Skills | ✅ Word, Excel, PowerPoint and PDF skills the agent loads when it needs them, with helpers and self-checks |
| 11 Web search and fetch | ✅ The agent searches and reads pages through the server (the sandbox stays offline), with sources listed under answers |
| 12 MCP connectors | ✅ Gmail, Drive, Calendar, Slack and Notion through their official MCP servers; sign-ins encrypted and kept on the server; reads run, writes ask |
| 13 Browser tool | ✅ A real headless browser for sites with no API; buying, sending and deleting ask with a picture of the page; passwords, cards and CAPTCHAs go to you in a live take-over |
| 14 Subagents | ✅ Researchers, workers and a reviewer the agent starts with the Agent tool; up to 5 at once, each with a token budget; folded cards in the chat |
| 15 Scheduled tasks | ✅ Tasks that run later or on a repeating schedule, in your time zone, unattended; they wait for your OK on anything irreversible and notify you by browser push or email |
| 16 Auth, multi-user and deployment | Next |

## Layout

```
apps/web         React app (Vite, TypeScript, Tailwind, TanStack Query)
apps/server      Fastify API
packages/agent   Agent runtime (Claude Agent SDK), shared by the server, CLI, runner and evals
sandbox/         Runner that runs inside each sandbox, Dockerfiles, egress proxy (see sandbox/README.md)
packages/shared  Zod schemas and types shared by everything
packages/webtools Web search and fetch, run on the host: SSRF guard, readable pages, untrusted wrapping
evals/           Eval tasks, checks and runner (see evals/README.md)
skills/          What the agent knows about making files: docx, xlsx, pptx, pdf (see skills/README.md)
docs/            Architecture and one file per build stage
```

## Getting started

Requires Node 22 (see `.nvmrc`) and pnpm (`corepack enable` or `npm i -g pnpm`).

```bash
cp .env.example .env        # add ANTHROPIC_API_KEY
pnpm install
pnpm dev                    # web on http://localhost:5173, API on http://localhost:8787
```

The web app calls the API through Vite's `/api` proxy. The header shows "Server connected" when it works.

## Try the app without an API key

```bash
pnpm --filter @sf/server dev:fake    # real server, scripted fake model, on :8787
pnpm --filter @sf/web dev            # http://localhost:5173
```

The fake model plays one job (it looks for notes, asks who the update is for, writes a file and reports back),
so you can click through the whole flow. Ask "What does the Acme Team plan cost?" for a second job: a web
search and a page read from a local demo site, answered with sources. Ask "Where is the team offsite?" for a third:
the agent asks you to connect a fake notes app (a real OAuth sign-in with a consent page), then reads it. Ask to
"Reorder printer paper from the supplier portal" for a fourth: the browser. It hands you the browser to sign in
(type anything), then asks before placing the order, with a picture of the page. Ask to "Research our three
competitors' prices" for a fifth: three researchers at once, then a reviewer. Ask "Every Monday at 9am, send me
a summary of the week's support tickets" for a sixth: the agent schedules it after you allow it, and **Run now** on
the Schedules page runs it unattended. Use `pnpm --filter @sf/server dev` with a real key instead.

Browser tests: `pnpm --filter @sf/web e2e` (set `PW_CHANNEL=chrome` to use your installed Chrome, and
`SF_SCREENSHOTS=./shots` to save screenshots).

## Run the server

```bash
pnpm --filter @sf/server dev                                   # API on http://localhost:8787
pnpm --filter @sf/server smoke "Create outputs/hello.txt"      # in another terminal
```

| Method | Path | Does |
|---|---|---|
| `POST` | `/sessions` | Create a session (`{ title? }`) |
| `GET` | `/sessions` · `/sessions/:id` | List · details (status, last event number, open questions) |
| `PATCH` · `DELETE` | `/sessions/:id` | Rename · delete (and its sandbox) |
| `POST` | `/sessions/:id/messages` | Send a message (`{ text }`); queued as a follow-up if the agent is working |
| `POST` | `/sessions/:id/stop` | Stop the current run |
| `POST` | `/sessions/:id/answers/:questionId` | Answer the agent's question (`{ answers: { "<question>": "<answer>" } }`) |
| `GET` | `/sessions/:id/events?after=N` | Events after number N |
| `POST` | `/sessions/:id/uploads` | Upload files (multipart, 100 MB each, 1 GB per task); attach their ids to a message |
| `GET` | `/sessions/:id/files` · `/sessions/:id/files/:fileId` | List · download (`?inline=1` to view safe types) |
| `GET` | `/sessions/:id/files/:fileId/preview.pdf` | PDF preview of an Office file (needs LibreOffice) |
| `GET` | `/connections` | The apps people can connect, and their status |
| `GET` | `/connections/:id/start?return_to=/path` · `/connections/:id/callback` | Connect an app (OAuth sign-in) · where the app sends the browser back |
| `DELETE` | `/connections/:id` | Disconnect (revokes the token where the app supports it) |
| `GET` | `/sessions/:id/browser/frame` | The browser's latest picture (204 if none); also sent live on the stream as `{ frame }` |
| `POST` | `/sessions/:id/browser/input` · `/sessions/:id/browser/done` | During a hand-off: a click, keys, text or scroll for the page · give the browser back |
| `GET` `POST` | `/schedules` | Scheduled tasks (with next and recent runs) · create one |
| `GET` `PATCH` `DELETE` | `/schedules/:id` | One scheduled task · change, pause or resume it · delete it |
| `POST` | `/schedules/:id/run` | Run it once now (its regular schedule stays) |
| `GET` · `POST` `DELETE` | `/notifications/push-key` · `/notifications/push-subscriptions` | The key browsers subscribe with · turn push on or off for a browser |
| `WS` | `/sessions/:id/stream?after=N` | Events after N, then live; reconnect with the last number you saw |

Everything is kept under `DATA_DIR` (default `./data`): the database `app.db` (tasks, their event history,
file records, the approval log), stored files in `files/`, and with the process sandbox, workspaces in `sandboxes/`.
Stop the server at any time: on the next start, tasks that were running are marked **Interrupted**, and **Resume**
(or any new message) continues the same agent conversation. Back up with
`sqlite3 data/app.db ".backup 'backup.db'"` plus a copy of `data/files/`.

## Run the agent from the terminal

```bash
mkdir -p tmp/workspace/uploads && cp ~/some.csv tmp/workspace/uploads/
pnpm --filter @sf/server cli "Analyse uploads/some.csv and save a bar chart to outputs/chart.png"
```

Add `--sandbox` to run it the way the server will: through the relay and a sandbox driver. With the default
`SANDBOX_DRIVER=process` there's still no isolation; `SANDBOX_DRIVER=docker` runs it in a hardened container
(see [sandbox/README.md](sandbox/README.md)).

> ⚠️ Without `SANDBOX_DRIVER=docker`, the agent's shell commands run on your machine. Use a throwaway VM or
> dev container for anything you don't trust.

## Evals

```bash
pnpm --filter @sf/evals eval:dry   # validate checks, no model calls
pnpm --filter @sf/evals eval       # run the suite against the model (needs ANTHROPIC_API_KEY)
```

See [evals/README.md](evals/README.md).

## Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
```

CI runs the same three on every pull request (`.github/workflows/ci.yml`).
