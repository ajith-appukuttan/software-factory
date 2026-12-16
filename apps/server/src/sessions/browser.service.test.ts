import { describe, expect, it } from "vitest";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { FakeRunnerDriver, gate } from "../test/fakeRunnerDriver";
import { SessionService } from "./service";
import { MemorySessionStore } from "./store";

function setup() {
  const held = gate();
  const driver = new FakeRunnerDriver(async function* () {
    await held.wait();
    yield { type: "assistant_text", id: "m", delta: "ok" };
  });
  const bus = new EventBus(new MemoryEventStore());
  const sessions = new MemorySessionStore();
  const svc = new SessionService({
    sessions, bus, textBatchMs: 5, browser: true,
    sandboxes: new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" }),
  });
  const sent = (sid: string) => driver.hostMessages.filter((h) => h.sessionId === sid).map((h) => h.msg);
  const events = async (sid: string) => (await bus.replay(sid, 0)).map((e) => e.event);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { driver, svc, held, sent, events, settle, sessions };
}

const FRAME = { t: "browser_frame", url: "https://shop.example/login", title: "Sign in", jpeg: "aGVsbG8=" } as const;

describe("the browser", () => {
  it("turns the browser on for runs, and keeps only the latest frame, outside the history", async () => {
    const { driver, svc, sent, events, settle } = setup();
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "go", attachments: [] });
    expect(sent(s.id).find((m) => m.t === "start")).toMatchObject({ config: { browser: true } });
    expect(await svc.browserFrame("u1", s.id)).toBeUndefined();

    const seen: string[] = [];
    const off = svc.onBrowserFrame(s.id, (f) => seen.push(f.title));
    driver.emit(s.id, FRAME);
    driver.emit(s.id, { ...FRAME, title: "Sign in again" });
    await settle();
    off();
    expect(seen).toEqual(["Sign in", "Sign in again"]);
    expect(await svc.browserFrame("u1", s.id)).toMatchObject({ url: FRAME.url, title: "Sign in again", jpeg: FRAME.jpeg });
    expect(JSON.stringify(await events(s.id))).not.toContain(FRAME.jpeg);
    // Someone else's task: not found, not the frame.
    await expect(svc.browserFrame("u2", s.id)).rejects.toThrow();
  });

  it("relays input only during a hand-off, then gives the browser back", async () => {
    const { driver, svc, sent, events, settle, sessions } = setup();
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "go", attachments: [] });
    await expect(svc.browserInput("u1", s.id, { kind: "type", text: "x" })).rejects.toThrow(/isn't handed over/);

    driver.emit(s.id, { t: "browser_handoff", reason: "Sign in to the shop." });
    await settle();
    expect((await sessions.get(s.id))?.status).toBe("waiting");
    expect(await events(s.id)).toContainEqual(expect.objectContaining({ type: "browser_handoff", reason: "Sign in to the shop." }));

    await svc.browserInput("u1", s.id, { kind: "type", text: "hunter2" });
    await svc.browserInput("u1", s.id, { kind: "key", key: "Enter" });
    await expect(svc.browserInput("u2", s.id, { kind: "type", text: "x" })).rejects.toThrow();
    expect(sent(s.id).filter((m) => m.t === "browser_input")).toEqual([
      { t: "browser_input", input: { kind: "type", text: "hunter2" } },
      { t: "browser_input", input: { kind: "key", key: "Enter" } },
    ]);
    // What the person typed reached the runner only: it's not in the history.
    expect(JSON.stringify(await events(s.id))).not.toContain("hunter2");

    await svc.browserDone("u1", s.id);
    await settle();
    expect(sent(s.id)).toContainEqual({ t: "browser_handoff_done" });
    expect(await events(s.id)).toContainEqual(expect.objectContaining({ type: "browser_handoff_ended", by: "user" }));
    expect((await sessions.get(s.id))?.status).toBe("running");
    await expect(svc.browserDone("u1", s.id)).rejects.toThrow(/isn't handed over/);
  });

  it("stopping the run ends the hand-off", async () => {
    const { driver, svc, events, settle } = setup();
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "go", attachments: [] });
    driver.emit(s.id, { t: "browser_handoff", reason: "Solve the CAPTCHA." });
    await settle();
    await svc.stop("u1", s.id);
    await settle();
    expect(await events(s.id)).toContainEqual(expect.objectContaining({ type: "browser_handoff_ended", by: "stopped" }));
    await expect(svc.browserInput("u1", s.id, { kind: "type", text: "x" })).rejects.toThrow(/isn't handed over/);
  });
});
