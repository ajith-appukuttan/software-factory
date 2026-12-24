# Stage 15: Scheduled tasks

> **Phase:** Autonomy · **Estimate:** 1.5 weeks · **Depends on:** 09 (and 12 for app-based tasks) · **Unblocks:** recurring reports, monitors
> **Milestone:** week 24: scheduled tasks and cloud runs.

## Goal

Users (or the agent, with approval) can schedule a task to run once later or on a repeating schedule. Each run starts a fresh session, works without anyone watching, stops safely before irreversible steps, and notifies the user when it's done or needs them.

## Why

"Every Monday, summarise last week's sales" or "Tomorrow at 9, check whether the vendor replied" are among the most useful things a coworker does, and they only work if runs can happen unattended.

## Design

```
schedules table ──► Scheduler (BullMQ repeatable jobs; node-cron locally)
                         │ fires
                         ▼
                  SessionManager.createScheduled(schedule)
                         │  new session, first message = schedule.prompt,
                         │  config.unattended = true
                         ▼
                    normal agent run ──► done / waiting ──► Notifier (email, web push)
```

## Steps

### 1. Schema

```ts
export const schedules = sqliteTable("schedules", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  cron: text("cron"),                 // for repeating
  runAt: text("run_at"),              // for one-off (ISO)
  tz: text("tz").notNull(),           // IANA, e.g. America/New_York
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  notify: text("notify", { mode: "json" }).$type<{ email: boolean; push: boolean }>(),
  lastRunAt: text("last_run_at"),
  lastSessionId: text("last_session_id"),
  createdBySessionId: text("created_by_session_id"),
  createdAt: text("created_at").notNull(),
});
```

Exactly one of `cron` / `runAt`.

### 2. Scheduler (`apps/server/src/scheduler/`)

**Local:** `node-cron` with the schedule's `tz`; one-offs with `setTimeout` (re-armed on boot).

**Prod:** BullMQ:

```ts
await queue.add("run-schedule", { scheduleId }, {
  jobId: `sched:${id}`,
  repeat: cron ? { pattern: cron, tz } : undefined,
  delay: runAt ? Date.parse(runAt) - Date.now() : undefined,
  removeOnComplete: 100, removeOnFail: 100,
});
```

A worker handles `run-schedule`:

1. Load the schedule; skip if disabled or deleted.
2. **Skip overlap:** if the previous run's session is still running, record a skipped run and stop.
3. Check the user's budget (Stage 16); if over, notify and stop.
4. `createScheduled()` → session titled `<name> · <date>`, linked by `scheduleId`.
5. Update `lastRunAt`, `lastSessionId`.

On boot, re-sync all enabled schedules with the queue (idempotent by `jobId`).

### 3. Unattended mode

When `config.unattended` is set, append to the system prompt:

```
This run was started by a schedule. Nobody is watching and nobody can answer questions now.
- Don't use ask_user. Choose the most reasonable reading of the task, state it at the top
  of your final message, and continue.
- Do everything that's reversible. When you reach a step that can't be undone (sending,
  publishing, paying, deleting), request it normally: it will wait for the user's approval.
  Then finish all other work.
- End with a short summary: what you did, what's waiting for approval, anything odd.
```

`ask_user` is removed from the tool list in unattended runs. Approval requests still pause that step; the session's status becomes `waiting`, and the timeout for approvals in scheduled runs is longer (24 h).

### 4. Creating schedules

**From the agent:** a `schedule_create({ name, prompt, cron?, runAt?, tz? })` tool, tier `ask` (Stage 06). The approval card reads: "Create scheduled task **Weekly sales summary** · Weekdays at 8:40 (New York) · 'Summarise yesterday's Slack #sales…'". The prompt must be self-contained, because each run starts fresh. Tell the agent so in the tool description.

**From the UI:** `/schedules` page:

- list with name, next run (computed with `cron-parser` in the user's zone), last run (link to its session), enabled toggle
- New / Edit form: name, prompt, "Repeat" (presets: every weekday, weekly on…, monthly on day…, custom cron) or "Once at", time zone, notify options
- "Run now" button (fires once immediately)
- Delete with confirm

Routes: `GET/POST /schedules`, `PATCH/DELETE /schedules/:id`, `POST /schedules/:id/run`.

**Jitter:** if a user picks an exact hour (e.g. 9:00), quietly offset by a minute or two per schedule so thousands of runs don't fire at the same second. Show the real time in the UI.

### 5. Notifications (`apps/server/src/notify/`)

| Event | Message |
|---|---|
| Scheduled run finished | "✅ Weekly sales summary is ready" + the agent's 2-line summary + link |
| Run waiting for approval | "⏸ Weekly sales summary needs your OK to send 1 email" + link |
| Run failed | "⚠️ Weekly sales summary failed: <error>" + link |

- **Email:** Resend or SES, simple HTML template.
- **Web push:** service worker in the React app, VAPID keys, `web-push` on the server; ask permission from the Schedules page, not on first visit.
- Also used for interactive sessions that hit `waiting` while the tab is hidden (Stage 06).

## Files

- `apps/server/src/db/schema.ts` (schedules)
- `apps/server/src/scheduler/{index,local,bullmq,worker}.ts`
- `apps/server/src/notify/{email,push,index}.ts`
- `sandbox/runner/src/tools/scheduleCreate.ts`
- `apps/server/src/agent/systemPrompt.ts` (unattended section)
- `apps/web/src/pages/Schedules.tsx`, `components/ScheduleForm.tsx`, `public/sw.js`

## Tests

| Test | Expect |
|---|---|
| Cron `40 8 * * 1-5` in `America/New_York` across a DST change | Fires at 8:40 local both sides |
| Previous run still going | New run skipped and logged |
| Server restart | Schedules re-armed; no duplicates |
| Agent creates a schedule | Approval card; schedule exists only after Allow |
| Unattended run hits a send | Waits; notification sent; other work finished |
| `ask_user` in unattended run | Not available |

E2E: "Every weekday at 8:40, summarise yesterday's Slack #sales and email me" runs three days in a row (use a fake clock in tests; real run in staging).

## Done when

- [x] Repeating and one-off schedules run on time in the user's time zone.
- [x] Unattended runs finish everything reversible and wait only on irreversible steps.
- [ ] Email and push notifications arrive for done / waiting / failed. (Built and tested against fakes; real delivery needs Resend keys and a browser outside the test runner.)

## Risks

- **Runaway cost** from frequent schedules: minimum interval 1 hour by default; per-schedule monthly cap.
- **Stale prompts** that reference "this conversation": the tool description and form helper text say prompts must stand alone; the agent rewrites them that way when creating.
- **Approval piles:** summarise all waiting approvals in one daily digest if there are many.

## As built

- **One process, no Redis.** The app has one server and SQLite, so the scheduler is the plan's "local" one.
  - `Timers` keeps one timer per schedule. Arming again replaces the timer, so restarts and edits never make
    duplicates, and waits longer than setTimeout's 24.8-day limit are taken in steps.
  - Times come from `cron-parser` in the schedule's own zone, so DST is handled: tests cover spring forward
    and fall back.
  - BullMQ belongs with Stage 16, when there's more than one server. Until then, running two servers on one
    database would fire every schedule twice.
- **Schema:** migration 004 adds `schedules` (exactly one of `cron`/`run_at`, checked by the database),
  `schedule_runs` (every fire: started, skipped or failed, with the reason), `push_subscriptions`, and
  `sessions.schedule_id`.
- **Rules:**
  - 5-field cron only.
  - At most hourly (`SCHEDULE_MIN_INTERVAL_MIN`).
  - One-offs in the future and at most a year ahead.
  - 200 runs per schedule per month (`SCHEDULE_MONTHLY_RUNS`); past that, runs are skipped and logged.
  - 50 schedules per person.
  - Overlap: if the previous run is still going or waiting for the person, the new one is skipped and
    logged.
  - Repeating runs missed while the server was off aren't made up. A missed one-off runs on start if it's
    less than a day late; otherwise it's logged as missed.
- **Jitter:** each schedule fires 0–90 seconds after its stated time (fixed per schedule). The UI shows the
  stated time.
- **Unattended runs:**
  - Sessions with a `schedule_id` run with `unattended`: the plan's prompt section is added (the summary's
    first two lines become the notification), `AskUserQuestion` isn't offered, and a question from the agent
    is declined by the host anyway.
  - Approvals wait 24 hours instead of 30 minutes, and a sandbox with an open approval or question isn't
    stopped for being idle.
  - Scheduled runs can't create schedules.
- **Time zone:** the browser sends its zone with every message (scheduled runs use the schedule's). The agent
  is told the person's zone and local time, so "tomorrow at 9" means theirs.
- **`schedule_create`** (`mcp__sf__schedule_create`) always asks. The card reads, for example: Create
  scheduled task "Weekly sales summary", Weekdays at 8:40 AM (New York), with the prompt. After Allow, the
  host creates it, and only for that exact input, used once (the same check as app calls in Stage 12). A
  one-off's `run_at` is a local time in `tz`; times skipped by DST move an hour on.
- **Notifications** (`apps/server/src/notify`):
  - Done: "<name> is ready" plus the summary.
  - Waiting: "<name> needs your OK". Approvals within 3 seconds are grouped into one notification
    ("2 things: …").
  - Failed: "<name> failed" (also used when a run couldn't start).
  - Channels: web push (`web-push`; VAPID keys made once in `DATA_DIR/vapid.json` unless set; subscriptions
    that are gone are removed) and email through Resend's HTTP API.
  - Until sign-in (Stage 16), email goes to the single `NOTIFY_EMAIL_TO`.
  - When the task's tab is in the background, a new approval or question shows a browser notification
    (client-side, no server push).
  - The plan's daily digest of approvals isn't built.
- **UI:**
  - `/schedules` (sidebar: Scheduled tasks): each schedule's description in words, next run (in its own zone,
    named when it isn't the browser's), recent runs linked to their tasks, a pause switch, Run now, Edit and
    Delete.
  - The form has presets (every weekday, every day, weekly on chosen days, monthly, once, custom cron), a
    time-zone picker and a live description ("Runs: Every Monday and Friday at 8:40 AM (New York)").
  - Notifications are turned on from this page only, never on first visit; `public/sw.js` shows them and
    opens the task on click.
  - Scheduled runs are titled "<name>, Dec 17" and say at the top that a schedule started them.
- **Tests:**
  - Fake clock: DST both ways, three weekdays in a row across a DST change, overlap skip, restart without
    duplicates, missed one-offs, monthly cap, run now.
  - Unattended: the run finishes its other work while two sends wait, gets one grouped notification, and
    can't ask questions; failures are notified.
  - Schedules the agent creates: the approval card, nothing created before Allow or when declined.
  - Routes, email and push channels, and the form's cron conversion both ways.
  - Browser tests: create in the form, pause, run now; the agent schedules one from a chat.
- **Not verified here:** real email delivery (needs Resend keys) and real push delivery (headless test browsers
  block notifications), and the 24-hour approval wait over a real day.

## Next

[Stage 16: Auth, multi-user and deployment](./16-auth-multi-user-deployment.md)
