import { createHash } from "node:crypto";
import { CronExpressionParser } from "cron-parser";
import type { ScheduleWhen } from "@sf/shared";
export { localToUtc } from "@sf/shared";

/** Up to this many seconds after the stated time, fixed per schedule, so schedules set for 9:00 don't all start at once. */
export const JITTER_S = 90;

export function jitterMs(id: string): number {
  return (createHash("sha256").update(id).digest().readUInt32BE(0) % (JITTER_S + 1)) * 1000;
}

/** The next time a schedule fires strictly after `after`, or null when it won't again. */
export function nextFire(s: { id: string; when: ScheduleWhen; tz: string; lastRunAt: string | null }, after: Date): Date | null {
  if ("runAt" in s.when) return s.lastRunAt ? null : new Date(s.when.runAt);
  // The stated time after `after`, minus the jitter, so a run that fired late in its minute isn't picked again.
  const it = CronExpressionParser.parse(s.when.cron, { currentDate: new Date(after.getTime() - jitterMs(s.id)), tz: s.tz });
  return new Date(it.next().getTime() + jitterMs(s.id));
}

/** The stated times (no jitter) of the next n runs, for showing and for checks. */
export function nextTimes(cron: string, tz: string, from: Date, n: number): Date[] {
  const it = CronExpressionParser.parse(cron, { currentDate: from, tz });
  return Array.from({ length: n }, () => new Date(it.next().getTime()));
}

/** Why this cron can't be used, or null. Five fields only; runs no more often than every minIntervalMin minutes. */
export function cronProblem(cron: string, tz: string, minIntervalMin: number, now = new Date()): string | null {
  if (cron.trim().split(/\s+/).length !== 5) return "Use a 5-field cron: minute hour day-of-month month day-of-week.";
  let times: Date[];
  try {
    times = nextTimes(cron, tz, now, 12);
  } catch (err) {
    return `That cron expression isn't valid: ${err instanceof Error ? err.message : String(err)}`;
  }
  for (let i = 1; i < times.length; i++) {
    if (times[i]!.getTime() - times[i - 1]!.getTime() < minIntervalMin * 60_000) {
      return `Schedules can run at most once every ${minIntervalMin >= 60 ? `${minIntervalMin / 60} hour${minIntervalMin === 60 ? "" : "s"}` : `${minIntervalMin} minutes`}.`;
    }
  }
  return null;
}

/** Timers, swappable for a fake clock in tests. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/** setTimeout's limit (about 24.8 days): longer waits are done in steps. */
const MAX_DELAY = 2 ** 31 - 1;

/**
 * One timer per schedule. arm() (re)computes the next time from `next` and replaces any timer, so calling it
 * again (on edit, on restart) never makes a duplicate. When a timer fires, `fire` runs and the schedule is armed again.
 */
export class Timers {
  private timers = new Map<string, { handle: unknown; at: number }>();
  private stopped = false;

  constructor(private readonly o: { clock: Clock; next: (id: string, after: Date) => Date | null; fire: (id: string) => Promise<void> }) {}

  arm(id: string): Date | null {
    this.disarm(id);
    if (this.stopped) return null;
    const at = this.o.next(id, new Date(this.o.clock.now()));
    if (!at) return null;
    this.schedule(id, at.getTime());
    return at;
  }

  private schedule(id: string, at: number) {
    const delay = Math.max(0, at - this.o.clock.now());
    const handle = this.o.clock.setTimeout(() => {
      if (this.timers.get(id)?.handle !== handle) return;
      if (at > this.o.clock.now()) return this.schedule(id, at); // a long wait, in steps
      this.timers.delete(id);
      void this.o.fire(id).finally(() => {
        if (!this.timers.has(id)) this.arm(id);
      });
    }, Math.min(delay, MAX_DELAY));
    this.timers.set(id, { handle, at });
  }

  disarm(id: string) {
    const t = this.timers.get(id);
    if (t) this.o.clock.clearTimeout(t.handle);
    this.timers.delete(id);
  }

  /** When this schedule's timer is set for. */
  armedAt(id: string): Date | null {
    const t = this.timers.get(id);
    return t ? new Date(t.at) : null;
  }

  get size() {
    return this.timers.size;
  }

  stop() {
    this.stopped = true;
    for (const id of [...this.timers.keys()]) this.disarm(id);
  }
}
