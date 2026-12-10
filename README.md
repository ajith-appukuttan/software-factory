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
| 02 Eval harness | Next |

## Layout

```
apps/web         React app (Vite, TypeScript, Tailwind, TanStack Query)
apps/server      Fastify API and the agent runtime (Claude Agent SDK)
packages/shared  Zod schemas and types shared by both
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

> ⚠️ Until the sandbox (Stage 03) exists, the agent's shell commands run on your machine. File writes outside
> `tmp/workspace` are refused, but shell commands are not contained. Use a throwaway VM or dev container.

## Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
```

CI runs the same three on every pull request (`.github/workflows/ci.yml`).
