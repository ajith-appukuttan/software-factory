# Stage 00: Repo and tooling

> **Phase:** Spike · **Estimate:** 0.5 week · **Depends on:** — · **Unblocks:** everything

## Goal

A pnpm + Turborepo monorepo where `pnpm dev` starts the React app and the API server together, with shared TypeScript types, linting, tests and CI.

## Why

Every later stage shares types between the server and the browser (events, tasks, approvals). Setting up the monorepo and CI first means those types are checked on both sides from day one.

## Design

```
software-factory/
├── apps/web          React + Vite
├── apps/server       Fastify API + agent code
├── packages/shared   Zod schemas and TS types used by both
├── sandbox/          Docker image (Stage 03)
├── skills/           SKILL.md folders (Stage 10)
├── evals/            eval tasks and runner (Stage 02)
└── docs/
```

- **Package manager:** pnpm (fast, strict, good workspace support).
- **Task runner:** Turborepo, for caching `build`, `lint`, `test`.
- **TypeScript:** one `tsconfig.base.json`; each package extends it. `strict: true`.
- **Module format:** ESM everywhere (`"type": "module"`).

## Steps

### 1. Root workspace

```bash
cd software-factory
pnpm init
cat > pnpm-workspace.yaml <<'EOF'
packages:
  - "apps/*"
  - "packages/*"
  - "evals"
EOF
pnpm add -Dw turbo typescript @types/node vitest eslint @eslint/js typescript-eslint prettier
```

`tsconfig.base.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true
  }
}
```

`turbo.json`:

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": ["dist/**"] },
    "dev": { "cache": false, "persistent": true },
    "lint": {},
    "typecheck": { "dependsOn": ["^build"] },
    "test": { "dependsOn": ["^build"] }
  }
}
```

Root `package.json` scripts:

```json
{
  "scripts": {
    "dev": "turbo dev",
    "build": "turbo build",
    "lint": "turbo lint",
    "typecheck": "turbo typecheck",
    "test": "turbo test",
    "eval": "pnpm --filter evals run eval"
  }
}
```

### 2. Shared package

```bash
mkdir -p packages/shared/src && cd packages/shared
pnpm init
pnpm add zod
```

`packages/shared/package.json`: name `@sf/shared`, `"main": "src/index.ts"`, `"types": "src/index.ts"` (no build step needed while both apps use TS-aware bundlers).

`src/index.ts` starts with a placeholder export; Stage 04 fills it.

### 3. Web app

```bash
pnpm create vite apps/web --template react-ts
cd apps/web
pnpm add @sf/shared@workspace:* zustand @tanstack/react-query react-markdown remark-gfm rehype-highlight clsx
pnpm add -D tailwindcss @tailwindcss/vite
```

- Add the Tailwind plugin to `vite.config.ts` and `@import "tailwindcss";` to `src/index.css`.
- Proxy API calls in dev so the browser sees one origin:

```ts
// apps/web/vite.config.ts
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": { target: "http://localhost:8787", ws: true, rewrite: p => p.replace(/^\/api/, "") },
    },
  },
});
```

- Initialise shadcn/ui (`pnpm dlx shadcn@latest init`) and add `button`, `card`, `dialog`, `textarea`, `scroll-area`, `badge`.

### 4. Server

```bash
mkdir -p apps/server/src && cd apps/server
pnpm init
pnpm add @sf/shared@workspace:* fastify @fastify/websocket @fastify/multipart @fastify/cors zod pino dotenv
pnpm add -D tsx @types/node
```

`src/index.ts`:

```ts
import "dotenv/config";
import Fastify from "fastify";

const app = Fastify({ logger: true });
app.get("/health", async () => ({ ok: true }));
await app.listen({ port: Number(process.env.PORT ?? 8787), host: "0.0.0.0" });
```

Scripts: `"dev": "tsx watch src/index.ts"`, `"build": "tsc -p ."`, `"start": "node dist/index.js"`.

### 5. Environment

`.env.example` at the root:

```
ANTHROPIC_API_KEY=
MODEL_MAIN=
MODEL_FAST=
PORT=8787
DATA_DIR=./data
SANDBOX_IMAGE=software-factory-sandbox:latest
TOKEN_ENC_KEY=            # 32-byte base64, Stage 12
```

`.gitignore`: `node_modules`, `dist`, `.env`, `data/`, `.turbo`, `evals/results/`.

### 6. Lint and format

- `eslint.config.js` with `typescript-eslint` recommended rules and React hooks rules for `apps/web`.
- `.prettierrc` with your house style.
- Optional: `lefthook` or `husky` + `lint-staged` to run Prettier on commit.

### 7. CI

`.github/workflows/ci.yml`:

```yaml
name: ci
on: [pull_request, push]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm test
```

### 8. README

Write a short root `README.md`: what the project is, prerequisites (Node 20, pnpm, Docker), `cp .env.example .env`, `pnpm i`, `pnpm dev`, and a link to `docs/`.

## Files

- `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`
- `apps/web/*` (Vite scaffold), `apps/server/src/index.ts`
- `packages/shared/src/index.ts`
- `.env.example`, `.gitignore`, `.github/workflows/ci.yml`, `README.md`

## Tests

- `apps/server/src/health.test.ts`: start the app with `app.inject`, expect `GET /health` → `{ ok: true }`.
- `apps/web/src/App.test.tsx`: renders without crashing (Vitest + Testing Library + jsdom).

## Done when

- [ ] `pnpm i && pnpm dev` serves the web app on `:5173` and `GET /api/health` returns `{ ok: true }` through the Vite proxy.
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally and in CI.
- [ ] A type exported from `@sf/shared` can be imported in both apps.

## Risks

- **Workspace import errors** (`@sf/shared` not found): check the `workspace:*` version and that `moduleResolution` is `Bundler`.
- **ESM/CJS mismatch** with older packages: keep `tsx` for dev; use `createRequire` for the odd CJS-only package.

## Next

[Stage 01: Agent loop CLI spike](./01-agent-loop-cli-spike.md)
