import { describeWhen, TimeZone, type AgentEvent, type Schedule, type ScheduleInput, type SchedulePatch } from "@sf/shared";
import type { EventBus } from "../events/bus";
import type { Notifier } from "../notify";
import { ConflictError, NotFoundError } from "../sessions/errors";
import { newId, type SessionService } from "../sessions/service";
import { isTerminal, type SessionStore } from "../sessions/store";
import type { ScheduleRecord, ScheduleStore } from "./store";
import { cronProblem, localToUtc, nextFire, realClock, Timers, type Clock } from "./timing";

export class ScheduleError extends Error {}

export interface ScheduleServiceOptions {
  store: ScheduleStore;
  sessions: SessionService;
  sessionStore: SessionStore;
  bus: EventBus;
  notifier?: Notifier;
  clock?: Clock;
  /** Repeating schedules run at most this often. Default 60 minutes. */
  minIntervalMin?: number;
  /** Runs one schedule may start in a calendar month (UTC). Default 200. */
  monthlyCap?: number;
  /** Schedules per person. Default 50. */
  maxPerUser?: number;
  /** A one-off missed while the server was off still runs on start if it's no older than this. Default 24 hours. */
  catchUpMs?: number;
  log?: (m: string) => void;
}

/** How long notifications for one run wait to group approvals that come together. */
const WAITING_DEBOUNCE_MS = 3_000;

/**
 * Scheduled tasks: storing them, firing them on time in their own time zone, and starting each run as a
 * fresh unattended session. Runs never overlap: if the last one is still going, the new one is skipped and logged.
 * One process holds the timers (see docs/stages/15-scheduled-tasks.md for running several servers).
 */
export class ScheduleService {
  private readonly timers: Timers;
  private readonly clock: Clock;
  private readonly log: (m: string) => void;
  private readonly watching = new Map<string, () => void>();

  constructor(private readonly o: ScheduleServiceOptions) {
    this.clock = o.clock ?? realClock;
    this.log = o.log ?? (() => {});
    this.timers = new Timers({
      clock: this.clock,
      next: (id, after) => {
        const s = this.o.store.get(id);
        return s?.enabled ? nextFire(s, after) : null;
      },
      fire: (id) => this.fire(id).then(() => undefined),
    });
  }

  private now() {
    return new Date(this.clock.now());
  }

  /** Arms every enabled schedule. One-offs missed while the server was off run now if they're recent, else are logged as missed. */
  start() {
    const catchUp = this.o.catchUpMs ?? 24 * 3600_000;
    for (const s of this.o.store.listEnabled()) {
      if ("runAt" in s.when && !s.lastRunAt && Date.parse(s.when.runAt) < this.clock.now() - catchUp) {
        const at = this.now().toISOString();
        this.o.store.addRun(s.id, { at, outcome: "skipped", reason: "The server was off at the time, and it's now more than a day late." });
        this.o.store.update(s.id, { lastRunAt: at, updatedAt: at });
        continue;
      }
      this.timers.arm(s.id);
    }
    this.log(`schedules: ${this.timers.size} armed`);
  }

  stop() {
    this.timers.stop();
    for (const off of this.watching.values()) off();
    this.watching.clear();
  }

  // ---- reading ------------------------------------------------------------------

  async list(userId: string): Promise<Schedule[]> {
    return Promise.all(this.o.store.list(userId).map((s) => this.toDto(s)));
  }

  async get(userId: string, id: string): Promise<Schedule> {
    return this.toDto(this.require(userId, id));
  }

  private require(userId: string, id: string): ScheduleRecord {
    const s = this.o.store.get(id);
    if (!s || s.userId !== userId) throw new NotFoundError("schedule");
    return s;
  }

  private async toDto(s: ScheduleRecord): Promise<Schedule> {
    const runs = await Promise.all(
      this.o.store.runs(s.id, 10).map(async (r) => {
        const status = r.sessionId ? (await this.o.sessionStore.get(r.sessionId))?.status : undefined;
        return { ...r, ...(status ? { status } : {}) };
      }),
    );
    const next = s.enabled ? (this.timers.armedAt(s.id) ?? nextFire(s, this.now())) : null;
    return {
      id: s.id, name: s.name, prompt: s.prompt, when: s.when, tz: s.tz, notify: s.notify, enabled: s.enabled,
      nextRunAt: next?.toISOString() ?? null, lastRunAt: s.lastRunAt, runs, createdBySessionId: s.createdBySessionId, createdAt: s.createdAt,
    };
  }

  // ---- changing -----------------------------------------------------------------

  /** Why this timing can't be used, or null. */
  private problem(when: ScheduleInput["when"], tz: string): string | null {
    if (!TimeZone.safeParse(tz).success) return `"${tz}" isn't a time zone I know. Use a name like America/New_York.`;
    if ("cron" in when) return cronProblem(when.cron, tz, this.o.minIntervalMin ?? 60, this.now());
    const t = Date.parse(when.runAt);
    if (Number.isNaN(t)) return "That time isn't valid.";
    if (t <= this.clock.now()) return "That time has already passed.";
    if (t > this.clock.now() + 366 * 24 * 3600_000) return "One-off tasks can be at most a year ahead.";
    return null;
  }

  async create(userId: string, input: ScheduleInput, createdBySessionId?: string): Promise<Schedule> {
    const problem = this.problem(input.when, input.tz);
    if (problem) throw new ScheduleError(problem);
    if (this.o.store.list(userId).length >= (this.o.maxPerUser ?? 50)) throw new ScheduleError(`You can have at most ${this.o.maxPerUser ?? 50} scheduled tasks.`);
    const now = this.now().toISOString();
    const s: ScheduleRecord = {
      id: newId("sch"), userId, name: input.name, prompt: input.prompt, when: input.when, tz: input.tz, enabled: input.enabled,
      notify: input.notify, lastRunAt: null, lastSessionId: null, createdBySessionId: createdBySessionId ?? null, createdAt: now, updatedAt: now,
    };
    this.o.store.insert(s);
    this.timers.arm(s.id);
    this.log(`schedule ${s.id} created: ${describeWhen(s.when, s.tz)}`);
    return this.toDto(s);
  }

  async update(userId: string, id: string, patch: SchedulePatch): Promise<Schedule> {
    const cur = this.require(userId, id);
    const when = patch.when ?? cur.when;
    const tz = patch.tz ?? cur.tz;
    const timingChanged = patch.when !== undefined || patch.tz !== undefined;
    // An unchanged one-off that already ran can still be renamed or toggled.
    if (timingChanged || (patch.enabled && !cur.enabled && "cron" in when)) {
      const problem = this.problem(when, tz);
      if (problem) throw new ScheduleError(problem);
    }
    const next = this.o.store.update(id, {
      ...patch,
      // A one-off given a new time runs again.
      ...(timingChanged && "runAt" in when ? { lastRunAt: null } : {}),
      updatedAt: this.now().toISOString(),
    })!;
    this.timers.arm(id);
    return this.toDto(next);
  }

  async delete(userId: string, id: string) {
    this.require(userId, id);
    this.timers.disarm(id);
    this.o.store.delete(id);
  }

  /** Runs it once now, as a schedule would (its next regular run stays as it was). */
  async runNow(userId: string, id: string): Promise<string> {
    this.require(userId, id);
    const r = await this.fire(id, true);
    if (r.outcome !== "started") throw new ConflictError(r.reason ?? "It didn't start.");
    return r.sessionId!;
  }

  /**
   * schedule_create from the agent, after the person allowed it. Input as the tool takes it: cron or run_at
   * (local time in tz). Returns what to tell the agent.
   */
  async createFromAgent(userId: string, sessionId: string, input: Record<string, unknown>): Promise<{ ok: boolean; content: string }> {
    const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string).trim() : "");
    const tz = str("tz");
    let when: ScheduleInput["when"];
    if (str("cron") && str("run_at")) return { ok: false, content: "Give either cron (repeating) or run_at (once), not both." };
    if (str("cron")) when = { cron: str("cron") };
    else if (str("run_at")) {
      const at = TimeZone.safeParse(tz).success ? localToUtc(str("run_at"), tz) : null;
      if (!at) return { ok: false, content: `I couldn't read run_at "${str("run_at")}" in ${tz || "that time zone"}. Use a local time like 2026-12-18T09:00.` };
      when = { runAt: at.toISOString() };
    } else return { ok: false, content: "Give cron (for repeating runs) or run_at (for one run)." };
    try {
      const s = await this.create(userId, { name: str("name").slice(0, 80) || "Scheduled task", prompt: str("prompt"), when, tz, notify: { email: true, push: true }, enabled: true }, sessionId);
      const next = s.nextRunAt ? new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(s.nextRunAt)) : "never";
      return { ok: true, content: `Scheduled "${s.name}": ${describeWhen(s.when, s.tz)}. First run: ${next}. The person can change or delete it on the Schedules page.` };
    } catch (err) {
      return { ok: false, content: err instanceof ScheduleError ? err.message : `Couldn't create it: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // ---- running ------------------------------------------------------------------

  private async fire(id: string, manual = false): Promise<{ outcome: "started" | "skipped" | "failed"; sessionId?: string; reason?: string }> {
    const s = this.o.store.get(id);
    if (!s || (!s.enabled && !manual)) return { outcome: "skipped", reason: "It's turned off." };
    const at = this.now();
    const record = (r: { outcome: "started" | "skipped" | "failed"; sessionId?: string; reason?: string }) => {
      this.o.store.addRun(id, { at: at.toISOString(), ...r });
      if (r.outcome !== "started") this.log(`schedule ${id} ${r.outcome}: ${r.reason}`);
      return r;
    };

    // Never two runs of one schedule at once.
    if (s.lastSessionId) {
      const prev = await this.o.sessionStore.get(s.lastSessionId);
      if (prev && !isTerminal(prev.status)) return record({ outcome: "skipped", reason: `The previous run was still ${prev.status === "waiting" ? "waiting for you" : "going"}.` });
    }
    const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();
    const cap = this.o.monthlyCap ?? 200;
    if (this.o.store.startedSince(id, monthStart) >= cap) return record({ outcome: "skipped", reason: `It reached its limit of ${cap} runs this month.` });

    const date = new Intl.DateTimeFormat("en-US", { timeZone: s.tz, month: "short", day: "numeric" }).format(at);
    try {
      const session = await this.o.sessions.createScheduled(s.userId, { title: `${s.name}, ${date}`, scheduleId: id });
      this.o.store.update(id, { lastRunAt: at.toISOString(), lastSessionId: session.id, updatedAt: at.toISOString() });
      this.watch(s, session.id);
      await this.o.sessions.send(s.userId, session.id, { text: s.prompt, attachments: [], tz: s.tz });
      this.log(`schedule ${id} started ${session.id}`);
      return record({ outcome: "started", sessionId: session.id });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.o.store.update(id, { lastRunAt: at.toISOString(), updatedAt: at.toISOString() });
      void this.o.notifier?.notify({ userId: s.userId, kind: "failed", title: `${s.name} couldn't start`, body: reason, path: "/schedules", channels: s.notify });
      return record({ outcome: "failed", reason });
    }
  }

  /** Follows one run and notifies when it's done, failed, or waiting for the person. */
  private watch(s: ScheduleRecord, sessionId: string) {
    const path = `/s/${sessionId}`;
    let lastText = "";
    let currentText = "";
    let lastTextId = "";
    let waiting: string[] = [];
    let timer: unknown;
    const notify = (kind: "done" | "waiting" | "failed", title: string, body: string) =>
      void this.o.notifier?.notify({ userId: s.userId, kind, title, body, path, channels: s.notify });
    const flushWaiting = () => {
      timer = undefined;
      if (!waiting.length) return;
      const things = waiting.length === 1 ? waiting[0]! : `${waiting.length} things: ${waiting.slice(0, 3).join("; ")}${waiting.length > 3 ? "…" : ""}`;
      notify("waiting", `${s.name} needs your OK`, things);
      waiting = [];
    };
    const off = this.o.bus.subscribe(sessionId, (e) => {
      const ev = e.event as AgentEvent;
      if (ev.type === "assistant_text") {
        if (ev.id !== lastTextId) currentText = "";
        lastTextId = ev.id;
        currentText += ev.delta;
        lastText = currentText;
      } else if (ev.type === "approval_request") {
        waiting.push(`${ev.action}${ev.target ? `: ${ev.target}` : ""}`.slice(0, 160));
        if (!timer) timer = this.clock.setTimeout(flushWaiting, WAITING_DEBOUNCE_MS);
      } else if (ev.type === "status" && isTerminal(ev.state)) {
        if (timer) this.clock.clearTimeout(timer);
        timer = undefined;
        if (ev.state === "done") notify("done", `${s.name} is ready`, summaryOf(lastText));
        else if (ev.state === "error" || ev.state === "interrupted") notify("failed", `${s.name} failed`, ev.error ?? "The run stopped unexpectedly.");
        this.watching.get(sessionId)?.();
      }
    });
    this.watching.set(sessionId, () => {
      off();
      this.watching.delete(sessionId);
    });
  }
}

/** The first two lines of the agent's final message, plain and short. */
export function summaryOf(text: string): string {
  const lines = text
    .split("\n")
    .map((l) => l.replace(/^[#>*\-\s]+/, "").replace(/\*\*|__|`/g, "").trim())
    .filter(Boolean);
  return lines.slice(0, 2).join("\n").slice(0, 280);
}
