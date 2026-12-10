# Stage 09: Persistence

> **Phase:** MVP · **Estimate:** 1 week · **Depends on:** 04 · **Unblocks:** 12, 15, 16

## Goal

Sessions, events, approvals, tasks, files and the audit log are stored in SQLite (Postgres later), so everything survives a server restart and runs can be resumed.

## Why

Until now the event store was in memory. Real users close tabs, servers restart, and scheduled runs happen while nobody is watching. All of that needs durable state.

## Design

- **Drizzle ORM** with `better-sqlite3` locally; the same schema runs on Postgres with `drizzle-orm/node-postgres` (Stage 16).
- **Event-sourced sessions:** `events` is the source of truth for the conversation. `sessions`, `tasks`, `approvals` and `files` are read-optimised tables kept in step with it.
- **WAL mode** for SQLite so reads don't block writes.

Full ER diagram: [ARCHITECTURE.md §6](../ARCHITECTURE.md#6-data-model).

## Steps

### 1. Install

```bash
cd apps/server
pnpm add drizzle-orm better-sqlite3
pnpm add -D drizzle-kit @types/better-sqlite3
```

### 2. Schema (`apps/server/src/db/schema.ts`)

```ts
import { sqliteTable, text, integer, blob, primaryKey, index } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  monthlyTokenBudget: integer("monthly_token_budget").default(5_000_000),
  createdAt: text("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  title: text("title"),
  status: text("status").notNull().default("idle"),   // idle|running|waiting|done|error|interrupted
  sandboxId: text("sandbox_id"),
  sdkSessionId: text("sdk_session_id"),
  scheduleId: text("schedule_id"),
  lastSeq: integer("last_seq").notNull().default(0),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, t => ({ byUser: index("sessions_user_updated").on(t.userId, t.updatedAt) }));

export const events = sqliteTable("events", {
  sessionId: text("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  type: text("type").notNull(),
  payload: text("payload", { mode: "json" }).notNull(),
  at: text("at").notNull(),
}, t => ({ pk: primaryKey({ columns: [t.sessionId, t.seq] }) }));

export const approvals = sqliteTable("approvals", { /* id, sessionId, reqId, action, target, detail,
  status: pending|allowed|denied|expired, decidedBy, decidedAt, createdAt */ });

export const tasks = sqliteTable("tasks", { /* id, sessionId, subject, description, activeForm, status, position */ });

export const files = sqliteTable("files", { /* id, sessionId, name, mime, size, sha256, kind: upload|output,
  storageKey, previewKey, sandboxPath, note, createdAt */ });

export const connections = sqliteTable("connections", { /* Stage 12 */ });
export const schedules   = sqliteTable("schedules",   { /* Stage 15 */ });

export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: text("session_id").notNull(),
  tool: text("tool").notNull(),
  input: text("input", { mode: "json" }),
  tier: text("tier"),
  decision: text("decision"),
  decidedBy: text("decided_by"),
  at: text("at").notNull(),
});
```

Until Stage 16 adds sign-in, use a single seeded `local` user.

### 3. Migrations

```bash
pnpm drizzle-kit generate      # writes SQL to src/db/migrations
```

Run migrations on server start (`migrate(db, { migrationsFolder })`). Commit the generated SQL.

### 4. Connection (`apps/server/src/db/index.ts`)

```ts
const sqlite = new Database(path.join(process.env.DATA_DIR!, "app.db"));
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 5000");
export const db = drizzle(sqlite, { schema });
```

### 5. SQLite event store (replaces the in-memory one)

```ts
export const sqliteEventStore: EventStore = {
  async append(env) {
    db.transaction(tx => {
      tx.insert(events).values({ sessionId: env.sessionId, seq: env.seq, type: env.event.type, payload: env.event, at: env.at }).run();
      tx.update(sessions).set({ lastSeq: env.seq, updatedAt: env.at, ...projectStatus(env.event) })
        .where(eq(sessions.id, env.sessionId)).run();
      project(tx, env);                    // update tasks / approvals / files tables when relevant
    });
  },
  async lastSeq(id) { /* select last_seq */ },
  async after(id, seq, limit = 1000) { /* select … where seq > ? order by seq limit ? */ },
};
```

`project()` keeps the read tables in step: `task_update` → replace that session's tasks; `approval_request`/`approval_decided` → upsert approvals; `file` → already inserted by the file store; `status` → `sessions.status`.

### 6. Restart recovery

On server start:

1. Find sessions with status `running` or `waiting`.
2. Their runners' control connections are gone. Stop those containers (keep volumes).
3. Set `approvals.status = 'expired'` where pending.
4. Publish `{ type: "status", state: "interrupted" }` to each.

The UI shows **Resume** for interrupted sessions. Resume sends `{ t: "start", prompt: "Continue where you left off.", resume: sdkSessionId }` to a fresh runner.

### 7. Resuming conversations

When the runner reports `{ t: "sdk_session", sdkSessionId }`, save it. Every later run in that session passes `resume` so the agent keeps its full conversation history. The SDK stores its transcript files under the container user's home, so mount a small per-session volume there (e.g. `/home/agent/.claude`), or set the SDK's config directory to `/workspace/.agent`.

### 8. Auto-titles

After the first assistant message finishes, call `MODEL_FAST` with the first user message: "Give this task a 3–6 word title." Save it and publish a `session_updated` event (add to the union) so the sidebar updates.

### 9. Backups

- Local: `sqlite3 app.db ".backup 'backup.db'"` daily via cron.
- Prod: Postgres managed backups (Stage 16).

## Files

- `apps/server/src/db/{index,schema,project}.ts`, `apps/server/src/db/migrations/*`
- `apps/server/src/events/sqliteStore.ts`
- `apps/server/src/sessions/recovery.ts`, `apps/server/src/sessions/title.ts`
- `drizzle.config.ts`

## Tests

- Store: append 10,000 events across 50 sessions concurrently → per-session seqs are 1…N with no gaps.
- Projection: replaying a fixture session's events rebuilds the same tasks/approvals/status as the live run.
- Recovery: start a run with the fake runner, kill the server process, start again → session `interrupted`, pending approvals `expired`.
- Resume: the second run receives `resume` with the saved SDK session id.
- Migration: a fresh DB migrates up cleanly in CI.

## Done when

- [ ] Kill the server mid-run, start it again: the UI shows the full history and a working Resume.
- [ ] Follow-up messages continue the same agent conversation.
- [ ] Sessions get titles automatically.

## Risks

- **Write contention** in SQLite with many sessions: WAL + batched text events are enough for tens of concurrent users; Postgres beyond that.
- **Event table size:** ~1–5k events per long session. Add an index on `(session_id, seq)` (the primary key) and archive sessions older than 90 days.
- **SDK transcript storage** location may change between versions: keep its path in one config value.

## Next

[Stage 10: Skills](./10-skills.md)
