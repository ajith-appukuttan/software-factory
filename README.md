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
| 04 Server API and event streaming | Next |

## Layout

```
apps/web         React app (Vite, TypeScript, Tailwind, TanStack Query)
apps/server      Fastify API
packages/agent   Agent runtime (Claude Agent SDK), shared by the server, CLI, runner and evals
sandbox/         Runner that runs inside each sandbox, Dockerfiles, egress proxy (see sandbox/README.md)
packages/shared  Zod schemas and types shared by everything
evals/           Eval tasks, checks and runner (see evals/README.md)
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

## Run the agent from the terminal (Stage 01 spike)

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
