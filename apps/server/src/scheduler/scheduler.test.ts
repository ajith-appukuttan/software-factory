import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, RunConfig } from "@sf/shared";
import type { RunAgentOptions } from "@sf/agent";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { Notifier, type Notification } from "../notify";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { SessionService } from "../sessions/service";
import { MemorySessionStore } from "../sessions/store";
import { FakeRunnerDriver, gate } from "../test/fakeRunnerDriver";
import { ScheduleError, ScheduleService, summaryOf } from "./service";
import { MemoryScheduleStore } from "./store";
import { cronProblem, jitterMs, localToUtc, nextFire, Timers, type Clock } from "./timing";

/** A clock tests move by hand. advance() runs due timers in order and lets their async work settle. */
class FakeClock implements Clock {
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private seq = 0;
  constructor(public t: number) {}
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers = this.timers.filter((x) => x.id !== h);
  };
  get pending() {
    return this.timers.length;
  }
  async advanceTo(time: number) {
    for (;;) {
      await settle();
      const due = this.timers.filter((x) => x.at <= time).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = due.at;
      due.fn();
    }
    this.t = time;
    await settle();
  }
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

const NY = "America/New_York";
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("timing", () => {
  it("weekdays at 8:40 in New York fire at 8:40 local on both sides of a DST change", () => {
    const s = { id: "sch_dst", when: { cron: "40 8 * * 1-5" }, tz: NY, lastRunAt: null };
    const j = jitterMs(s.id);
    expect(j).toBeGreaterThanOrEqual(0);
    expect(j).toBeLessThanOrEqual(90_000);
    // Spring forward: Sunday 8 March 2026.
    let at = new Date("2026-03-05T20:00:00Z");
    const fires: string[] = [];
    for (let i = 0; i < 4; i++) {
      at = nextFire(s, at)!;
      fires.push(new Date(at.getTime() - j).toISOString());
    }
    expect(fires).toEqual(["2026-03-06T13:40:00.000Z", "2026-03-09T12:40:00.000Z", "2026-03-10T12:40:00.000Z", "2026-03-11T12:40:00.000Z"]);
    // Fall back: Sunday 1 November 2026.
    expect(new Date(nextFire(s, new Date("2026-10-30T20:00:00Z"))!.getTime() - j).toISOString()).toBe("2026-11-02T13:40:00.000Z");
    // Firing late within its jitter doesn't pick the same time again.
    const t = nextFire(s, new Date("2026-03-09T12:00:00Z"))!;
    expect(nextFire(s, t)!.getTime() - t.getTime()).toBe(24 * 3600_000);
  });

  it("one-offs fire once", () => {
    const s = { id: "x", when: { runAt: "2026-12-18T14:00:00.000Z" }, tz: NY };
    expect(iso(nextFire({ ...s, lastRunAt: null }, new Date("2026-12-17T00:00:00Z")))).toBe("2026-12-18T14:00:00.000Z");
    expect(nextFire({ ...s, lastRunAt: "2026-12-18T14:00:01Z" }, new Date())).toBeNull();
  });

  it("checks cron: five fields, valid, at most hourly", () => {
    expect(cronProblem("40 8 * * 1-5", NY, 60)).toBeNull();
    expect(cronProblem("0 * * * *", NY, 60)).toBeNull();
    expect(cronProblem("*/30 * * * *", NY, 60)).toMatch(/at most once every 1 hour/);
    expect(cronProblem("0,30 9 * * *", NY, 60)).toMatch(/at most once/);
    expect(cronProblem("0 0 8 * * 1", NY, 60)).toMatch(/5-field/);
    expect(cronProblem("61 8 * * *", NY, 60)).toMatch(/isn't valid/);
    expect(cronProblem("*/30 * * * *", NY, 30)).toBeNull();
  });

  it("reads local times in a zone, including DST edges", () => {
    expect(iso(localToUtc("2026-12-18T09:00", NY))).toBe("2026-12-18T14:00:00.000Z");
    expect(iso(localToUtc("2026-07-01T09:00", NY))).toBe("2026-07-01T13:00:00.000Z");
    expect(iso(localToUtc("2026-07-01T09:00", "Asia/Kolkata"))).toBe("2026-07-01T03:30:00.000Z");
    expect(iso(localToUtc("2026-03-08T02:30", NY))).toBe("2026-03-08T07:30:00.000Z"); // doesn't exist: an hour on (3:30 EDT)
    expect(iso(localToUtc("2026-11-01T01:30", NY))).toBe("2026-11-01T05:30:00.000Z"); // happens twice: the first (EDT)
    expect(iso(localToUtc("2026-12-18T09:00:00-05:00", "UTC"))).toBe("2026-12-18T14:00:00.000Z");
    expect(localToUtc("tomorrow at 9", NY)).toBeNull();
  });

  it("timers: one per schedule, re-armed after each fire; arming again replaces, never duplicates; long waits in steps", async () => {
    const clock = new FakeClock(Date.parse("2026-01-01T00:00:00Z"));
    const fired: string[] = [];
    const timers = new Timers({ clock, next: (id, after) => new Date(after.getTime() + (id === "far" ? 60 * 24 * 3600_000 : 3600_000)), fire: async (id) => void fired.push(id) });
    timers.arm("a");
    timers.arm("a");
    timers.arm("far");
    expect(clock.pending).toBe(2);
    await clock.advanceTo(clock.t + 3 * 3600_000);
    expect(fired).toEqual(["a", "a", "a"]);
    await clock.advanceTo(Date.parse("2026-03-02T00:00:01Z"));
    expect(fired.filter((x) => x === "far")).toEqual(["far"]); // 60 days: more than setTimeout's limit
    timers.stop();
    expect(clock.pending).toBe(0);
  });
});

/** A schedule service over the real session service and runner protocol, with a scripted agent and a fake clock. */
function setup(o: { agent?: (opts: RunAgentOptions) => AsyncIterable<AgentEvent>; start?: string } = {}) {
  const clock = new FakeClock(Date.parse(o.start ?? "2026-03-05T12:00:00Z"));
  const configs: RunConfig[] = [];
  const driver = new FakeRunnerDriver(
    o.agent ??
      async function* () {
        yield { type: "assistant_text", id: "m1", delta: "## Done\nSummarised 42 messages.\nSent nothing.\nMore detail." };
      },
  );
  const bus = new EventBus(new MemoryEventStore());
  const sessionStore = new MemorySessionStore();
  const sessions = new SessionService({ sessions: sessionStore, bus, textBatchMs: 1, sandboxes: new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" }) });
  const sent: Notification[] = [];
  const notifier = new Notifier({ push: { send: async (n) => void sent.push(n) }, email: { send: async () => {} } });
  const store = new MemoryScheduleStore();
  const make = () => new ScheduleService({ store, sessions, sessionStore, bus, notifier, clock });
  const svc = make();
  sessions.setScheduling(svc);
  const started = () => driver.hostMessages.filter((h) => h.msg.t === "start");
  for (const h of driver.hostMessages) if (h.msg.t === "start") configs.push(h.msg.config!);
  return { clock, driver, bus, sessionStore, sessions, svc, store, sent, make, started };
}

const weekdays = { name: "Sales summary", prompt: "Summarise yesterday's #sales channel in Slack.", when: { cron: "40 8 * * 1-5" }, tz: NY, notify: { email: true, push: true }, enabled: true };

describe("scheduled runs", () => {
  it("runs three weekdays in a row at 8:40 New York time, each in a fresh unattended session, and says it's done", async () => {
    const t = setup();
    const s = await t.svc.create("u1", weekdays);
    t.svc.start();
    expect(s.nextRunAt).toBe(new Date(Date.parse("2026-03-05T13:40:00Z") + jitterMs(s.id)).toISOString());
    await t.clock.advanceTo(Date.parse("2026-03-10T14:00:00Z")); // Thu, Fri, (weekend), Mon after the DST change, Tue
    const starts = t.started();
    expect(starts).toHaveLength(4);
    for (const st of starts) {
      expect(st.msg).toMatchObject({ prompt: weekdays.prompt, config: { unattended: true, timezone: NY } });
      expect(st.msg.t === "start" && st.msg.config).not.toHaveProperty("scheduling");
    }
    const list = await t.sessions.list("u1");
    expect(list.map((x) => x.title).sort()).toEqual(["Sales summary, Mar 10", "Sales summary, Mar 5", "Sales summary, Mar 6", "Sales summary, Mar 9"]);
    expect(list.every((x) => x.scheduleId === s.id && x.status === "done")).toBe(true);
    const dto = await t.svc.get("u1", s.id);
    expect(dto.runs.map((r) => [r.outcome, r.status])).toEqual(Array(4).fill(["started", "done"]));
    expect(t.sent.filter((n) => n.kind === "done")).toHaveLength(4);
    expect(t.sent[0]).toMatchObject({ title: "Sales summary is ready", body: "Done\nSummarised 42 messages.", channels: { email: true, push: true } });
    expect(t.sent[0]!.path).toMatch(/^\/s\/s_/);
  });

  it("skips (and logs) a run while the previous one is still going", async () => {
    const hold = gate();
    const t = setup({
      agent: async function* () {
        await hold.wait();
        yield { type: "assistant_text", id: "m", delta: "ok" };
      },
    });
    const s = await t.svc.create("u1", { ...weekdays, when: { cron: "0 * * * *" } });
    t.svc.start();
    // 12:00 (now, plus its jitter), 13:00 and 14:00.
    await t.clock.advanceTo(t.clock.t + 2 * 3600_000 + 120_000);
    expect(t.started()).toHaveLength(1);
    const runs = (await t.svc.get("u1", s.id)).runs;
    expect(runs.map((r) => r.outcome)).toEqual(["skipped", "skipped", "started"]);
    expect(runs[0]!.reason).toBe("The previous run was still going.");
    hold.open();
  });

  it("a restart re-arms without running anything twice; a one-off runs once, and one missed while the server was off runs on start", async () => {
    const t = setup();
    await t.svc.create("u1", { ...weekdays, name: "Once", when: { runAt: "2026-03-05T15:00:00Z" } });
    await t.svc.create("u1", weekdays);
    t.svc.start();
    await t.clock.advanceTo(Date.parse("2026-03-05T14:00:00Z")); // the weekday one ran at 8:40 New York
    t.svc.stop();
    // The server was down from here until 15:30; the one-off was due at 15:00.
    t.clock.t = Date.parse("2026-03-05T15:30:00Z");
    const again = t.make();
    again.start();
    again.start(); // twice: still one timer each
    await t.clock.advanceTo(Date.parse("2026-03-06T12:00:00Z"));
    const titles = (await t.sessions.list("u1")).map((x) => x.title).sort();
    expect(titles).toEqual(["Once, Mar 5", "Sales summary, Mar 5"]);
    await t.clock.advanceTo(Date.parse("2026-03-06T14:00:00Z"));
    expect((await t.sessions.list("u1")).length).toBe(3); // Friday's run, once
    again.stop();
  });

  it("a one-off missed by more than a day is logged as missed, not run", async () => {
    const t = setup();
    const s = await t.svc.create("u1", { ...weekdays, when: { runAt: "2026-03-05T15:00:00Z" } });
    t.svc.stop();
    t.clock.t = Date.parse("2026-03-07T15:00:00Z");
    const again = t.make();
    again.start();
    await t.clock.advanceTo(t.clock.t + 3600_000);
    expect(t.started()).toHaveLength(0);
    expect((await again.get("u1", s.id)).runs[0]).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/more than a day late/) });
    expect((await again.get("u1", s.id)).nextRunAt).toBeNull();
  });

  it("stops at the monthly cap", async () => {
    const t = setup();
    const svc = new ScheduleService({ store: t.store, sessions: t.sessions, sessionStore: t.sessionStore, bus: t.bus, clock: t.clock, monthlyCap: 2 });
    const s = await svc.create("u1", { ...weekdays, when: { cron: "0 */2 * * *" } });
    svc.start();
    await t.clock.advanceTo(t.clock.t + 6 * 3600_000 + 120_000);
    expect((await svc.get("u1", s.id)).runs.map((r) => r.outcome)).toEqual(["skipped", "started", "started"]);
    expect((await svc.get("u1", s.id)).runs[0]!.reason).toBe("It reached its limit of 2 runs this month.");
    svc.stop();
  });

  it("validates: zone, frequency, the past; only the owner sees and changes it", async () => {
    const t = setup();
    await expect(t.svc.create("u1", { ...weekdays, tz: "Mars/Olympus" })).rejects.toThrow(ScheduleError);
    await expect(t.svc.create("u1", { ...weekdays, when: { cron: "*/10 * * * *" } })).rejects.toThrow(/at most once every 1 hour/);
    await expect(t.svc.create("u1", { ...weekdays, when: { runAt: "2026-03-01T00:00:00Z" } })).rejects.toThrow(/already passed/);
    const s = await t.svc.create("u1", weekdays);
    await expect(t.svc.get("u2", s.id)).rejects.toThrow(/not found/);
    await expect(t.svc.delete("u2", s.id)).rejects.toThrow(/not found/);
    expect(await t.svc.list("u2")).toEqual([]);
    // Turning it off disarms it; on again re-arms.
    const off = await t.svc.update("u1", s.id, { enabled: false });
    expect(off.nextRunAt).toBeNull();
    t.svc.start();
    await t.clock.advanceTo(t.clock.t + 2 * 24 * 3600_000);
    expect(t.started()).toHaveLength(0);
    expect((await t.svc.update("u1", s.id, { enabled: true })).nextRunAt).not.toBeNull();
    await t.svc.delete("u1", s.id);
    expect(await t.svc.list("u1")).toEqual([]);
  });

  it("run now starts it immediately and keeps the regular schedule", async () => {
    const t = setup();
    const s = await t.svc.create("u1", weekdays);
    const next = s.nextRunAt;
    const sid = await t.svc.runNow("u1", s.id);
    await settle();
    expect((await t.sessionStore.get(sid))?.scheduleId).toBe(s.id);
    expect((await t.svc.get("u1", s.id)).nextRunAt).toBe(next);
  });

  it("an unattended run finishes its other work while a send waits; one notification groups the approvals; questions aren't possible", async () => {
    let opts: RunAgentOptions | undefined;
    const t = setup({
      agent: async function* (o) {
        opts = o;
        const ask = await o.canUseTool("AskUserQuestion", { questions: [{ question: "Which channel?", header: "Channel", options: [{ label: "a", description: "" }, { label: "b", description: "" }], multiSelect: false }] }, { signal: new AbortController().signal, toolUseID: "q" } as never);
        yield { type: "assistant_text", id: "m0", delta: `asked: ${ask?.behavior}` };
        const sends = await Promise.all([
          o.canUseTool("mcp__gmail__send_email", { to: "boss@example.com", subject: "Sales" }, { signal: new AbortController().signal, toolUseID: "e1" } as never),
          o.canUseTool("mcp__slack__post_message", { channel: "#sales", text: "hi" }, { signal: new AbortController().signal, toolUseID: "e2" } as never),
        ]);
        yield { type: "assistant_text", id: "m1", delta: `Report written.\nSends: ${sends.map((x) => x?.behavior).join(", ")}` };
      },
    });
    const s = await t.svc.create("u1", { ...weekdays, when: { runAt: "2026-03-05T12:30:00Z" } });
    t.svc.start();
    await t.clock.advanceTo(Date.parse("2026-03-05T12:30:05Z"));
    await vi.waitFor(async () => expect((await t.sessions.list("u1"))[0]?.status).toBe("waiting"));
    expect(opts).toMatchObject({ unattended: true, timezone: NY });
    await t.clock.advanceTo(t.clock.t + 5_000); // the grouping window
    const waiting = t.sent.filter((n) => n.kind === "waiting");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ title: "Sales summary needs your OK", body: expect.stringMatching(/^2 things: /) });
    // The person allows one and declines the other later.
    const sid = (await t.sessions.list("u1"))[0]!.id;
    const detail = await t.sessions.detail("u1", sid);
    await t.sessions.approve("u1", sid, detail.pendingApprovals[0]!, true);
    await t.sessions.approve("u1", sid, detail.pendingApprovals[1]!, false);
    await vi.waitFor(async () => expect((await t.sessionStore.get(sid))?.status).toBe("done"));
    expect(t.sent.at(-1)).toMatchObject({ kind: "done", body: "Report written.\nSends: allow, deny" });
    void s;
  });

  it("a run that fails says so", async () => {
    const t = setup({
      agent: async function* () {
        yield { type: "status", state: "error", error: "Slack is down" };
      },
    });
    await t.svc.create("u1", { ...weekdays, when: { runAt: "2026-03-05T12:30:00Z" } });
    t.svc.start();
    await t.clock.advanceTo(Date.parse("2026-03-05T12:31:00Z"));
    await vi.waitFor(() => expect(t.sent.at(-1)).toMatchObject({ kind: "failed", title: "Sales summary failed" }));
  });

  it("summaries are the first two plain lines", () => {
    expect(summaryOf("# Weekly report\n\n**Sales** up 4%.\n- third")).toBe("Weekly report\nSales up 4%.");
    expect(summaryOf("")).toBe("");
  });
});

describe("the agent creating a schedule", () => {
  /** An interactive session whose agent calls schedule_create, as the real tool would: permission first, then the host. */
  function agentSchedules(input: Record<string, unknown>, opts: { allow: boolean }) {
    const results: string[] = [];
    const t = setup({
      agent: async function* (o) {
        const p = await o.canUseTool("mcp__sf__schedule_create", input, { signal: new AbortController().signal, toolUseID: "sc" } as never);
        results.push(p?.behavior ?? "none");
        if (p?.behavior === "allow") {
          const sf = o.mcpServers?.sf as unknown as { instance: { _registeredTools: Record<string, { handler?: (a: unknown, x: unknown) => Promise<{ content: { text: string }[] }>; callback?: (a: unknown, x: unknown) => Promise<{ content: { text: string }[] }> }> } };
          const tool = sf.instance._registeredTools.schedule_create!;
          const r = await (tool.handler ?? tool.callback)!(input, {});
          results.push(r.content[0]!.text);
        }
        yield { type: "assistant_text", id: "m", delta: "ok" };
      },
    });
    return { ...t, results, opts };
  }

  it("asks first; the schedule exists only after Allow, with the time read in the person's zone", async () => {
    const input = { name: "Vendor check", prompt: "Check whether Acme replied to the renewal email in Gmail and tell me.", run_at: "2026-03-06T09:00", tz: NY };
    const t = agentSchedules(input, { allow: true });
    const sess = await t.sessions.create("u1");
    const cards: AgentEvent[] = [];
    t.bus.subscribe(sess.id, (e) => {
      if (e.event.type === "approval_request") {
        cards.push(e.event);
        expect(t.store.list("u1")).toHaveLength(0); // not before the yes
        void t.sessions.approve("u1", sess.id, e.event.id, true);
      }
    });
    await t.sessions.send("u1", sess.id, { text: "Tomorrow at 9, check whether Acme replied", attachments: [], tz: NY });
    await vi.waitFor(async () => expect((await t.sessionStore.get(sess.id))?.status).toBe("done"));
    expect(t.started()[0]!.msg).toMatchObject({ config: { scheduling: true, timezone: NY } });
    expect(cards[0]).toMatchObject({ action: 'Create scheduled task "Vendor check"', target: "Once at 2026-03-06T09:00 (America/New_York)", detail: input.prompt });
    expect(t.results[0]).toBe("allow");
    expect(t.results[1]).toMatch(/^Scheduled "Vendor check": Once on Mar 6, 2026, 9:00 AM \(New York\)\./);
    const [sch] = await t.svc.list("u1");
    expect(sch).toMatchObject({ name: "Vendor check", when: { runAt: "2026-03-06T14:00:00.000Z" }, createdBySessionId: sess.id });
  });

  it("declined: nothing is created", async () => {
    const t = agentSchedules({ name: "x", prompt: "Do the weekly report from the shared drive.", cron: "0 9 * * 1", tz: NY }, { allow: false });
    const sess = await t.sessions.create("u1");
    t.bus.subscribe(sess.id, (e) => e.event.type === "approval_request" && void t.sessions.approve("u1", sess.id, e.event.id, false));
    await t.sessions.send("u1", sess.id, { text: "every monday", attachments: [] });
    await vi.waitFor(async () => expect((await t.sessionStore.get(sess.id))?.status).toBe("done"));
    expect(t.results).toEqual(["deny"]);
    expect(t.store.list("u1")).toHaveLength(0);
  });
});
