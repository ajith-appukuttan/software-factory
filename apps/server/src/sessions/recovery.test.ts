import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Envelope } from "@sf/shared";
import { openDb } from "../db";
import { SqliteAuditLog, SqliteEventStore, SqliteSessionStore } from "../db/stores";
import { EventBus } from "../events/bus";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { FakeRunnerDriver, type ScriptedAgent } from "../test/fakeRunnerDriver";
import { SessionService } from "./service";
import type { Titler } from "./title";

/** One "server process": its own database connection, bus, sandboxes and service, over a shared data file. */
function boot(file: string, agent: ScriptedAgent, titler?: Titler) {
  const db = openDb(file);
  const driver = new FakeRunnerDriver(agent);
  const bus = new EventBus(new SqliteEventStore(db));
  const sessions = new SqliteSessionStore(db);
  const sandboxes = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" });
  const svc = new SessionService({ sessions, bus, sandboxes, audit: new SqliteAuditLog(db), textBatchMs: 5, titler });
  const until = (id: string, state: string) =>
    new Promise<void>((resolve) => {
      const off = bus.subscribe(id, (e) => e.event.type === "status" && e.event.state === state && (off(), resolve()));
    });
  const events = async (id: string) => (await bus.replay(id, 0)).map((e: Envelope) => e.event);
  return { db, driver, bus, sessions, svc, until, events };
}

const ctx = { signal: new AbortController().signal } as never;
const questions = [{ question: "Who is it for?", header: "Audience", options: [{ label: "Leadership" }, { label: "The team" }], multiSelect: false }];

describe("restart recovery", () => {
  it("after a crash, waiting and running sessions come back interrupted, with nothing left to answer", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "sf-recover-")), "app.db");
    const a = boot(file, async function* (o) {
      if (o.prompt === "quick") {
        yield { type: "assistant_text", id: "m", delta: "Done." };
        return;
      }
      o.onSession?.("sdk-1");
      yield { type: "assistant_text", id: "m1", delta: "Working on it." };
      if (o.prompt.includes("ask")) await o.canUseTool("AskUserQuestion", { questions }, ctx);
      else await o.canUseTool("Bash", { command: "rm uploads/old_draft.md" }, ctx);
    });
    const asking = await a.svc.create("u1", "Asks a question");
    const approving = await a.svc.create("u1", "Needs an approval");
    const finished = await a.svc.create("u1", "Already done");
    let waiting = a.until(asking.id, "waiting");
    await a.svc.send("u1", asking.id, { text: "please ask", attachments: [] });
    await waiting;
    waiting = a.until(approving.id, "waiting");
    await a.svc.send("u1", approving.id, { text: "tidy up", attachments: [] });
    await waiting;
    const done = a.until(finished.id, "done");
    await a.svc.send("u1", finished.id, { text: "quick", attachments: [] });
    await done;
    // The process dies here: no shutdown, nothing flushed or announced.

    const b = boot(file, async function* (o) {
      o.onSession?.("sdk-1");
      yield { type: "assistant_text", id: "m2", delta: "Picking up again." };
    });
    expect((await b.svc.recover()).sort()).toEqual([asking.id, approving.id].sort());

    for (const id of [asking.id, approving.id]) {
      const d = await b.svc.detail("u1", id);
      expect(d).toMatchObject({ status: "interrupted", pendingQuestions: [], pendingApprovals: [] });
    }
    expect((await b.events(asking.id)).slice(-2)).toEqual([
      { type: "question_closed", id: expect.any(String), reason: "The server restarted." },
      { type: "status", state: "interrupted" },
    ]);
    expect((await b.events(approving.id)).slice(-2)).toEqual([
      { type: "approval_decided", id: expect.any(String), allow: false, by: "stopped" },
      { type: "status", state: "interrupted" },
    ]);
    expect((await b.svc.detail("u1", finished.id)).status).toBe("done");
    // The history from before the crash is all there.
    expect((await b.events(asking.id)).map((e) => e.type)).toContain("assistant_text");

    // Resuming continues the same agent conversation.
    const resumed = b.until(asking.id, "done");
    await b.svc.send("u1", asking.id, { text: "Continue where you left off.", attachments: [] });
    await resumed;
    expect(b.driver.hostMessages.map((h) => h.msg)).toEqual([{ t: "start", prompt: "Continue where you left off.", resume: "sdk-1", config: {} }]);

    // A second restart finds nothing to recover.
    expect(await boot(file, async function* () {}).svc.recover()).toEqual([]);
  });

  it("a clean shutdown leaves running sessions for recovery instead of marking them failed", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "sf-recover-")), "app.db");
    const a = boot(file, async function* (o) {
      await o.canUseTool("AskUserQuestion", { questions }, ctx);
      yield { type: "assistant_text", id: "m", delta: "ok" };
    });
    const s = await a.svc.create("u1", "Long task");
    const waiting = a.until(s.id, "waiting");
    await a.svc.send("u1", s.id, { text: "go", attachments: [] });
    await waiting;
    await a.svc.shutdown();
    await new Promise((r) => setTimeout(r, 50));
    expect((await a.sessions.get(s.id))!.status).toBe("waiting");

    const b = boot(file, async function* () {});
    expect(await b.svc.recover()).toEqual([s.id]);
    expect((await b.sessions.get(s.id))!.status).toBe("interrupted");
  });
});

describe("closing questions", () => {
  it("stopping a run closes its open question, so the card can't be answered", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "sf-recover-")), "app.db");
    const a = boot(file, async function* (o) {
      await o.canUseTool("AskUserQuestion", { questions }, ctx);
      yield { type: "assistant_text", id: "m", delta: "ok" };
    });
    const s = await a.svc.create("u1", "t");
    const waiting = a.until(s.id, "waiting");
    await a.svc.send("u1", s.id, { text: "go", attachments: [] });
    await waiting;
    await a.svc.stop("u1", s.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(await a.events(s.id)).toContainEqual({ type: "question_closed", id: expect.any(String), reason: "The run was stopped." });
  });
});

describe("titles", () => {
  const file = () => path.join(mkdtempSync(path.join(os.tmpdir(), "sf-title-")), "app.db");
  const quiet: ScriptedAgent = async function* () {
    yield { type: "assistant_text", id: "m", delta: "ok" };
  };

  it("names an untitled task from its first message, then from the model", async () => {
    let release!: (t: string) => void;
    const t = boot(file(), quiet, () => new Promise<string>((r) => (release = r)));
    const s = await t.svc.create("u1");
    await t.svc.send("u1", s.id, { text: "Can you turn the attached sales figures for Q3 into a short summary for the board?\nThanks!", attachments: [] });
    expect((await t.sessions.get(s.id))!.title).toBe("Can you turn the attached sales figures for Q3 into a…");
    const updated = new Promise<void>((r) => t.bus.subscribe(s.id, (e) => e.event.type === "session_updated" && e.event.title === "Q3 sales summary for the board" && r()));
    release("Q3 sales summary for the board");
    await updated;
    expect((await t.sessions.get(s.id))!.title).toBe("Q3 sales summary for the board");
  });

  it("keeps a name the person chose, and doesn't rename on later messages", async () => {
    let release!: (t: string) => void;
    const calls: string[] = [];
    const t = boot(file(), quiet, (m) => (calls.push(m), new Promise<string>((r) => (release = r))));
    const s = await t.svc.create("u1");
    await t.svc.send("u1", s.id, { text: "first", attachments: [] });
    await t.svc.rename("u1", s.id, "My own name");
    release("Model name");
    await new Promise((r) => setTimeout(r, 20));
    expect((await t.sessions.get(s.id))!.title).toBe("My own name");
    await t.svc.send("u1", s.id, { text: "second", attachments: [] });
    expect(calls).toEqual(["first"]);

    const named = await t.svc.create("u1", "Named at creation");
    await t.svc.send("u1", named.id, { text: "hello", attachments: [] });
    expect((await t.sessions.get(named.id))!.title).toBe("Named at creation");
    expect(calls).toEqual(["first"]);
  });

  it("a failing title model leaves the first-message title", async () => {
    const t = boot(file(), quiet, async () => {
      throw new Error("model down");
    });
    const s = await t.svc.create("u1");
    await t.svc.send("u1", s.id, { text: "Fix the chart colours", attachments: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect((await t.sessions.get(s.id))!.title).toBe("Fix the chart colours");
  });
});
