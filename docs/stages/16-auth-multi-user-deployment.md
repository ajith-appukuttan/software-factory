# Stage 16: Auth, multi-user and deployment

> **Phase:** MVP (sign-in, hosting) / Autonomy (scale) · **Estimate:** 2 weeks · **Depends on:** 09 · **Unblocks:** real users
> **Milestone:** week 10: MVP in use by 10 internal users (Stages 00–10 plus the first half of this stage).

## Goal

A hosted app with sign-in, strict per-user data separation, budgets, observability, and an infrastructure that runs many sandboxes safely.

## Why

Everything so far runs for one local user. Real users need accounts, their data kept apart, limits on spend, and a service that stays up.

## Design

```
                   ┌──────── CDN ────────┐
browser ──HTTPS──► │ React static build  │
        ──HTTPS──► │ api.yourapp.com     │──► API pods (2+) ──► Postgres
        ──WSS────► │                     │        │      └──► Redis (pub/sub, BullMQ, rate limits)
                   └─────────────────────┘        │      └──► S3 (files)
                                                  ▼
                                       Sandbox worker pool (K8s nodes with gVisor)
                                       relay + egress proxies as their own services
```

Two halves:

- **16a (for the MVP, week 10):** sign-in, per-user scoping, Postgres, S3, a single API instance, sandboxes on one or two dedicated hosts, basic budgets and error tracking.
- **16b (Autonomy phase):** multiple API instances, K8s sandbox pool, SSO, admin tools, full observability.

## Steps: 16a

### 1. Sign-in

- **Auth.js** (or Lucia, or a hosted provider such as Clerk/WorkOS) with Google and GitHub OAuth.
- Session in an `HttpOnly; Secure; SameSite=Lax` cookie; the WS upgrade reads the same cookie.
- Restrict sign-up to an allowlist of email domains for the internal pilot.
- CSRF: `SameSite=Lax` plus a double-submit token on state-changing routes.

### 2. Per-user scoping

- Every table with user data has `user_id` (directly or through `sessions`).
- A Fastify `preHandler` loads `req.user`; every query helper takes `userId` and adds `where user_id = ?`. No raw queries without it (lint rule or code review checklist).
- Routes that take an id (`/sessions/:id`, `/files/:fid`, `/approvals/:aid`) return **404**, not 403, for other users' ids.
- Sandbox volume names include the session id only; sessions belong to one user.

### 3. Postgres and S3

- Switch Drizzle to `drizzle-orm/node-postgres`; regenerate migrations for `pg` (`text` → `jsonb` for payloads, `timestamptz` for times).
- Move the file store behind an interface (`put`, `get`, `signedUrl`, `delete`), with `LocalStore` and `S3Store`. Downloads redirect to short-lived signed URLs.
- Data migration script for anything worth keeping from local SQLite.

### 4. Budgets

- `users.monthly_token_budget` and a `usage` table (user, month, input tokens, output tokens, cost).
- The relay (Stage 03) adds usage on each response and rejects with 429 when over; the runner turns that into a clear error event: "You've reached this month's usage limit."
- Settings page shows usage this month with a simple bar.

### 5. Error tracking and logs

- Sentry in both apps (source maps for the web build).
- `pino` JSON logs with `sessionId` and `userId` on every line.

### 6. Deploy

- Web: `vite build` → static hosting (Vercel/Netlify/S3+CloudFront); `VITE_API_URL` points at the API.
- API: Dockerfile for `apps/server`; deploy to Fly.io/Render/ECS; health check `/health`.
- Sandbox hosts: one or two VMs with Docker + gVisor; the API talks to their Docker daemons over TLS (mTLS client certs), never exposed publicly.
- Secrets in the platform's secret store; nothing in the image.
- GitHub Actions: on `main`, build images, run migrations, deploy staging; manual promote to prod.

## Steps: 16b

### 7. Multiple API instances

- **Event fan-out:** `bus.publish` also publishes to Redis channel `session:<id>`; every instance subscribes for sessions with open sockets.
- **Runner ownership:** the instance that starts a runner owns its control connection; record `owner_instance` on the session. Requests that need the runner (send, stop, approval) are forwarded to the owner over Redis or internal HTTP. If the owner dies, the session becomes `interrupted` and can be resumed anywhere.

### 8. Sandbox pool on Kubernetes

- A `sandbox-controller` service creates a Pod per session (instead of `dockerode`): `runtimeClassName: gvisor`, resource limits, `readOnlyRootFilesystem`, a PVC for `/workspace`, NetworkPolicy allowing only the relay and egress proxies.
- Control channel: the runner connects **out** to the controller over WebSocket with a per-session token (simpler than attaching to Pod stdio).
- Warm pool of idle Pods for fast starts; scale nodes on pending Pods.
- Alternatives: Fly Machines or Firecracker VMs, with the same controller interface.

### 9. Admin and enterprise

- Roles: `member`, `admin`. Admin pages: users, budgets, audit log search (Stage 06), connector allowlist, policy overrides (respecting the hard floor).
- SSO (SAML/OIDC) through WorkOS or similar; SCIM later.
- Data retention setting (e.g. delete sessions after N days) with a nightly job.

### 10. Observability

- OpenTelemetry traces: one trace per run, a span per model call and tool call, with token counts and durations.
- Dashboards: runs per day, success rate, median time to first event, cost per run, approval rate, sandbox start time, error rate by tool.
- Alerts: error rate > 5%, sandbox start p95 > 10 s, relay 5xx, queue backlog.

### 11. Rate limits

`@fastify/rate-limit` with Redis: e.g. 60 messages/min, 20 uploads/min, 10 session creations/min per user.

## Files

- `apps/server/src/auth/*`, `apps/server/src/routes/auth.ts`
- `apps/server/src/db/pg/*` (migrations)
- `apps/server/src/files/{store,localStore,s3Store}.ts`
- `apps/server/src/relay/budgets.ts`, `apps/server/src/usage/*`
- `apps/server/Dockerfile`, `infra/` (Terraform or Pulumi; K8s manifests in 16b)
- `.github/workflows/deploy.yml`
- `apps/web/src/pages/{SignIn,Settings,Admin}/*`

## Tests

| Test | Expect |
|---|---|
| User B requests user A's session, file, approval | 404 for each |
| WS to another user's session | Closed with 4404 |
| Over budget | 429 from relay; clear message in UI |
| CSRF: POST without token | 403 |
| Two API instances, client on B, runner on A | Events arrive; approval from B reaches A's runner |
| Kill the owner instance mid-run | Session `interrupted`; resume works on the other |
| Pod NetworkPolicy | Sandbox can't reach Postgres, Redis or the API |

## Done when

- [ ] **16a:** 10 internal users signed in and using it daily for two weeks; zero cross-user data access in tests and logs; budgets enforced; errors visible in Sentry.
- [ ] **16b:** two or more API instances and a K8s sandbox pool in production; dashboards and alerts live.

## Risks

- **Cross-user leaks** are the worst failure: the 404 tests above run in CI for every route; add a periodic automated check that samples routes with a second test user.
- **Sandbox infra cost:** stop idle containers fast, use a warm pool sized to real demand, and right-size limits from metrics.
- **Ops load:** start with a managed platform (Fly Machines) before running your own K8s if the team is small.

## Next

[Stage 17 (optional): Local folder access](./17-local-folder-access.md)
