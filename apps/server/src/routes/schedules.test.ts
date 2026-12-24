import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../app";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { ScheduleService } from "../scheduler/service";
import { MemoryPushStore, MemoryScheduleStore } from "../scheduler/store";
import { SessionService } from "../sessions/service";
import { MemorySessionStore } from "../sessions/store";
import { FakeRunnerDriver } from "../test/fakeRunnerDriver";

const driver = new FakeRunnerDriver(async function* () {
  yield { type: "assistant_text", id: "m", delta: "ok" };
});
const bus = new EventBus(new MemoryEventStore());
const sessionStore = new MemorySessionStore();
const sessions = new SessionService({ sessions: sessionStore, bus, textBatchMs: 1, sandboxes: new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" }) });
const schedules = new ScheduleService({ store: new MemoryScheduleStore(), sessions, sessionStore, bus });
const push = new MemoryPushStore();
const app = await buildApp({ logger: false }, { sessions, bus, schedules: { schedules, push: { publicKey: "BPUBLIC", store: push }, channels: { email: false, push: true } } });
afterAll(async () => {
  schedules.stop();
  await app.close();
});

const body = { name: "Weekly report", prompt: "Write the weekly report from the shared sales sheet.", when: { cron: "30 9 * * 1" }, tz: "America/New_York" };

describe("schedule routes", () => {
  it("create, list, edit, run now, delete", async () => {
    const created = await app.inject({ method: "POST", url: "/schedules", payload: body });
    expect(created.statusCode).toBe(201);
    const s = created.json();
    expect(s).toMatchObject({ name: "Weekly report", enabled: true, notify: { email: false, push: true }, runs: [] });
    expect(new Date(s.nextRunAt).getUTCDay()).toBe(1);

    const list = (await app.inject({ method: "GET", url: "/schedules" })).json();
    expect(list.items).toHaveLength(1);
    expect(list.channels).toEqual({ email: false, push: true });

    const edited = await app.inject({ method: "PATCH", url: `/schedules/${s.id}`, payload: { when: { cron: "0 8 * * 1-5" }, enabled: false } });
    expect(edited.json()).toMatchObject({ when: { cron: "0 8 * * 1-5" }, enabled: false, nextRunAt: null });

    const run = await app.inject({ method: "POST", url: `/schedules/${s.id}/run` });
    expect(run.statusCode).toBe(202);
    const { sessionId } = run.json();
    expect(sessionId).toMatch(/^s_/);
    const sess = (await app.inject({ method: "GET", url: `/sessions/${sessionId}` })).json();
    expect(sess).toMatchObject({ title: expect.stringMatching(/^Weekly report, /), scheduleId: s.id });

    expect((await app.inject({ method: "DELETE", url: `/schedules/${s.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/schedules/${s.id}` })).statusCode).toBe(404);
  });

  it("refuses bad schedules with a message people can act on", async () => {
    const bad = async (payload: object) => (await app.inject({ method: "POST", url: "/schedules", payload })).json().error;
    expect(await bad({ ...body, when: { cron: "*/5 * * * *" } })).toEqual({ code: "invalid_schedule", message: "Schedules can run at most once every 1 hour." });
    expect(await bad({ ...body, tz: "Nowhere/Land" })).toMatchObject({ code: "invalid_request" });
    expect(await bad({ ...body, when: { cron: "0 9 * * 1", runAt: "2027-01-01T00:00:00Z" } })).toMatchObject({ code: "invalid_request" });
    expect(await bad({ ...body, when: { runAt: "2020-01-01T00:00:00Z" } })).toEqual({ code: "invalid_schedule", message: "That time has already passed." });
    expect(await bad({ ...body, prompt: "" })).toMatchObject({ code: "invalid_request" });
    expect((await app.inject({ method: "POST", url: "/schedules/sch_nope/run" })).statusCode).toBe(404);
  });

  it("push: gives the key, stores https subscriptions, removes them", async () => {
    expect((await app.inject({ method: "GET", url: "/notifications/push-key" })).json()).toEqual({ publicKey: "BPUBLIC" });
    const sub = { endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } };
    expect((await app.inject({ method: "POST", url: "/notifications/push-subscriptions", payload: sub })).statusCode).toBe(204);
    expect(push.list("local")).toEqual([sub]);
    expect((await app.inject({ method: "POST", url: "/notifications/push-subscriptions", payload: { ...sub, endpoint: "http://insecure.example/x" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/notifications/push-subscriptions", payload: { endpoint: sub.endpoint } })).statusCode).toBe(204);
    expect(push.list("local")).toEqual([]);
  });
});
