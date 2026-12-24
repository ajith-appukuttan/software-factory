import type { PushSubscriptionInput, ScheduleNotify, ScheduleRun, ScheduleWhen } from "@sf/shared";
import type { Db } from "../db";

export interface ScheduleRecord {
  id: string;
  userId: string;
  name: string;
  prompt: string;
  when: ScheduleWhen;
  tz: string;
  enabled: boolean;
  notify: ScheduleNotify;
  lastRunAt: string | null;
  lastSessionId: string | null;
  createdBySessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RunRecord = Omit<ScheduleRun, "status">;

export interface ScheduleStore {
  insert(s: ScheduleRecord): void;
  get(id: string): ScheduleRecord | undefined;
  list(userId: string): ScheduleRecord[];
  listEnabled(): ScheduleRecord[];
  update(id: string, patch: Partial<Omit<ScheduleRecord, "id" | "userId" | "createdAt">>): ScheduleRecord | undefined;
  delete(id: string): void;
  addRun(scheduleId: string, run: RunRecord): void;
  /** Newest first. */
  runs(scheduleId: string, limit?: number): RunRecord[];
  /** Runs that started a session since this time (for the monthly cap). */
  startedSince(scheduleId: string, since: string): number;
}

export interface PushStore {
  save(userId: string, sub: PushSubscriptionInput): void;
  list(userId: string): PushSubscriptionInput[];
  remove(endpoint: string): void;
}

export class MemoryScheduleStore implements ScheduleStore {
  private rows = new Map<string, ScheduleRecord>();
  private runLog = new Map<string, RunRecord[]>();
  insert(s: ScheduleRecord) {
    this.rows.set(s.id, structuredClone(s));
  }
  get(id: string) {
    const r = this.rows.get(id);
    return r && structuredClone(r);
  }
  list(userId: string) {
    return [...this.rows.values()].filter((r) => r.userId === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => structuredClone(r));
  }
  listEnabled() {
    return [...this.rows.values()].filter((r) => r.enabled).map((r) => structuredClone(r));
  }
  update(id: string, patch: Partial<ScheduleRecord>) {
    const r = this.rows.get(id);
    if (!r) return undefined;
    Object.assign(r, structuredClone(patch));
    return structuredClone(r);
  }
  delete(id: string) {
    this.rows.delete(id);
    this.runLog.delete(id);
  }
  addRun(scheduleId: string, run: RunRecord) {
    const l = this.runLog.get(scheduleId) ?? [];
    l.unshift({ ...run });
    this.runLog.set(scheduleId, l);
  }
  runs(scheduleId: string, limit = 10) {
    return (this.runLog.get(scheduleId) ?? []).slice(0, limit).map((r) => ({ ...r }));
  }
  startedSince(scheduleId: string, since: string) {
    return (this.runLog.get(scheduleId) ?? []).filter((r) => r.outcome === "started" && r.at >= since).length;
  }
}

type Row = Record<string, unknown>;
const toSchedule = (r: Row): ScheduleRecord => ({
  id: r.id as string,
  userId: r.user_id as string,
  name: r.name as string,
  prompt: r.prompt as string,
  when: r.cron ? { cron: r.cron as string } : { runAt: r.run_at as string },
  tz: r.tz as string,
  enabled: r.enabled === 1,
  notify: JSON.parse(r.notify as string) as ScheduleNotify,
  lastRunAt: (r.last_run_at as string | null) ?? null,
  lastSessionId: (r.last_session_id as string | null) ?? null,
  createdBySessionId: (r.created_by_session_id as string | null) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

export class SqliteScheduleStore implements ScheduleStore {
  constructor(private readonly db: Db) {}

  insert(s: ScheduleRecord) {
    this.db
      .prepare(
        `INSERT INTO schedules (id, user_id, name, prompt, cron, run_at, tz, enabled, notify, last_run_at, last_session_id, created_by_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.id, s.userId, s.name, s.prompt, "cron" in s.when ? s.when.cron : null, "runAt" in s.when ? s.when.runAt : null, s.tz,
        s.enabled ? 1 : 0, JSON.stringify(s.notify), s.lastRunAt, s.lastSessionId, s.createdBySessionId, s.createdAt, s.updatedAt,
      );
  }
  get(id: string) {
    const r = this.db.prepare("SELECT * FROM schedules WHERE id = ?").get(id) as Row | undefined;
    return r && toSchedule(r);
  }
  list(userId: string) {
    return (this.db.prepare("SELECT * FROM schedules WHERE user_id = ? ORDER BY created_at").all(userId) as Row[]).map(toSchedule);
  }
  listEnabled() {
    return (this.db.prepare("SELECT * FROM schedules WHERE enabled = 1").all() as Row[]).map(toSchedule);
  }
  update(id: string, patch: Partial<ScheduleRecord>) {
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    const set = (c: string, v: string | number | null) => (cols.push(`${c} = ?`), vals.push(v));
    if (patch.name !== undefined) set("name", patch.name);
    if (patch.prompt !== undefined) set("prompt", patch.prompt);
    if (patch.when !== undefined) {
      set("cron", "cron" in patch.when ? patch.when.cron : null);
      set("run_at", "runAt" in patch.when ? patch.when.runAt : null);
    }
    if (patch.tz !== undefined) set("tz", patch.tz);
    if (patch.enabled !== undefined) set("enabled", patch.enabled ? 1 : 0);
    if (patch.notify !== undefined) set("notify", JSON.stringify(patch.notify));
    if (patch.lastRunAt !== undefined) set("last_run_at", patch.lastRunAt);
    if (patch.lastSessionId !== undefined) set("last_session_id", patch.lastSessionId);
    if (patch.updatedAt !== undefined) set("updated_at", patch.updatedAt);
    if (cols.length) this.db.prepare(`UPDATE schedules SET ${cols.join(", ")} WHERE id = ?`).run(...vals, id);
    return this.get(id);
  }
  delete(id: string) {
    this.db.prepare("DELETE FROM schedule_runs WHERE schedule_id = ?").run(id);
    this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id);
  }
  addRun(scheduleId: string, run: RunRecord) {
    this.db
      .prepare("INSERT INTO schedule_runs (schedule_id, at, outcome, session_id, reason) VALUES (?, ?, ?, ?, ?)")
      .run(scheduleId, run.at, run.outcome, run.sessionId ?? null, run.reason ?? null);
  }
  runs(scheduleId: string, limit = 10) {
    return (this.db.prepare("SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY at DESC, id DESC LIMIT ?").all(scheduleId, limit) as Row[]).map((r) => ({
      at: r.at as string,
      outcome: r.outcome as RunRecord["outcome"],
      ...(r.session_id ? { sessionId: r.session_id as string } : {}),
      ...(r.reason ? { reason: r.reason as string } : {}),
    }));
  }
  startedSince(scheduleId: string, since: string) {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ? AND outcome = 'started' AND at >= ?").get(scheduleId, since) as { n: number }).n;
  }
}

export class MemoryPushStore implements PushStore {
  private subs = new Map<string, { userId: string; sub: PushSubscriptionInput }>();
  save(userId: string, sub: PushSubscriptionInput) {
    this.subs.set(sub.endpoint, { userId, sub });
  }
  list(userId: string) {
    return [...this.subs.values()].filter((s) => s.userId === userId).map((s) => s.sub);
  }
  remove(endpoint: string) {
    this.subs.delete(endpoint);
  }
}

export class SqlitePushStore implements PushStore {
  constructor(private readonly db: Db) {}
  save(userId: string, sub: PushSubscriptionInput) {
    this.db
      .prepare("INSERT INTO push_subscriptions (endpoint, user_id, keys, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys")
      .run(sub.endpoint, userId, JSON.stringify(sub.keys), new Date().toISOString());
  }
  list(userId: string) {
    return (this.db.prepare("SELECT endpoint, keys FROM push_subscriptions WHERE user_id = ?").all(userId) as Row[]).map((r) => ({
      endpoint: r.endpoint as string,
      keys: JSON.parse(r.keys as string) as PushSubscriptionInput["keys"],
    }));
  }
  remove(endpoint: string) {
    this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
  }
}
