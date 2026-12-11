import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, Envelope } from "@sf/shared";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { FakeRunnerDriver, gate, type ScriptedAgent } from "../test/fakeRunnerDriver";
import { NotFoundError } from "./errors";
import { SessionService, type PermissionHandler } from "./service";
import { MemorySessionStore } from "./store";

function setup(agent: ScriptedAgent, permissions?: PermissionHandler) {
  const driver = new FakeRunnerDriver(agent);
  const bus = new EventBus(new MemoryEventStore());
  const sessions = new MemorySessionStore();
  const sandboxes = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" });
  const svc = new SessionService({ sessions, bus, sandboxes, permissions, textBatchMs: 5 });
  const events: Envelope[] = [];
  const watch = (id: string) => bus.subscribe(id, (e) => events.push(e));
  /** Resolves when the session reaches one of the given statuses. */
  const until = (id: string, ...states: string[]) =>
    new Promise<void>((resolve) => {
      const check = (e: Envelope) => e.event.type === "status" && states.includes(e.event.state) && (off(), resolve());
      const off = bus.subscribe(id, check);
    });
  const types = (id: string) => events.filter((e) => e.sessionId === id).map((e) => (e.event.type === "status" ? `status:${e.event.state}` : e.event.type));
  return { driver, bus, sessions, sandboxes, svc, events, watch, until, types };
}

const say = (text: string): ScriptedAgent =>
  async function* (o) {
    o.onSession?.("sdk-abc");
    yield { type: "status", state: "running" };
    for (const word of text.split(" ")) yield { type: "assistant_text", id: "m1", delta: `${word} ` };
    yield { type: "status", state: "done" };
  };

describe("SessionService", () => {
  it("runs a turn: user message, running, batched text, done", async () => {
    const t = setup(async function* (o) {
      o.onSession?.("sdk-abc");
      yield { type: "tool_call", id: "t1", name: "Read", input: { file_path: "x" } };
      yield { type: "tool_result", id: "t1", ok: true, summary: "ok" };
      for (const w of ["All", "done", "here."]) yield { type: "assistant_text", id: "m1", delta: `${w} ` };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "hello", attachments: [] });
    await done;
    expect(t.types(s.id)).toEqual(["user_message", "status:running", "tool_call", "tool_result", "assistant_text", "status:done"]);
    const text = t.events.find((e) => e.event.type === "assistant_text")!.event as Extract<AgentEvent, { type: "assistant_text" }>;
    expect(text.delta).toBe("All done here. "); // three deltas merged into one event
    expect((await t.svc.detail("u1", s.id)).status).toBe("done");
    expect((await t.sessions.get(s.id))!.sdkSessionId).toBe("sdk-abc");
  });

  it("queues a message sent while working and runs it next, continuing the conversation", async () => {
    const g = gate();
    const prompts: { prompt: string; resume?: string }[] = [];
    const t = setup(async function* (o) {
      prompts.push({ prompt: o.prompt, resume: o.resume });
      o.onSession?.("sdk-1");
      if (prompts.length === 1) await g.wait();
      yield { type: "assistant_text", id: `m${prompts.length}`, delta: `reply to ${o.prompt}` };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    await t.svc.send("u1", s.id, { text: "first", attachments: [] });
    await t.svc.send("u1", s.id, { text: "second", attachments: [] });
    const done = new Promise<void>((r) => {
      let n = 0;
      t.bus.subscribe(s.id, (e) => e.event.type === "status" && e.event.state === "done" && ++n === 2 && r());
    });
    g.open();
    await done;
    expect(prompts).toEqual([{ prompt: "first", resume: undefined }, { prompt: "second", resume: "sdk-1" }]);
    expect(t.driver.hostMessages.map((h) => h.msg.t)).toEqual(["start", "message"]);
  });

  it("stop ends the run as idle", async () => {
    const t = setup(async function* (o) {
      yield { type: "assistant_text", id: "m", delta: "working" };
      await new Promise((r) => o.signal?.addEventListener("abort", r));
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    await t.svc.send("u1", s.id, { text: "go", attachments: [] });
    await vi.waitFor(() => expect(t.types(s.id)).toContain("assistant_text"));
    const idle = t.until(s.id, "idle");
    await t.svc.stop("u1", s.id);
    await idle;
    expect((await t.svc.detail("u1", s.id)).status).toBe("idle");
  });

  it("AskUserQuestion: shows the question, waits, and returns the answers to the agent", async () => {
    let decision: unknown;
    const questions = [{ question: "Which format?", header: "Format", options: [{ label: "PDF" }, { label: "Word" }], multiSelect: false }];
    const t = setup(async function* (o) {
      decision = await o.canUseTool("AskUserQuestion", { questions }, { signal: new AbortController().signal } as never);
      yield { type: "assistant_text", id: "m", delta: "Thanks." };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const waiting = t.until(s.id, "waiting");
    await t.svc.send("u1", s.id, { text: "make a report", attachments: [] });
    await waiting;
    const q = t.events.find((e) => e.event.type === "question")!.event as Extract<AgentEvent, { type: "question" }>;
    expect(q.questions[0]!.question).toBe("Which format?");
    expect((await t.svc.detail("u1", s.id)).pendingQuestions).toEqual([q.id]);

    const done = t.until(s.id, "done");
    await t.svc.answer("u1", s.id, q.id, { "Which format?": "PDF" });
    await done;
    expect(decision).toMatchObject({ behavior: "allow", updatedInput: { questions, answers: { "Which format?": "PDF" } } });
    expect(t.types(s.id)).toEqual(["user_message", "status:running", "question", "status:waiting", "question_answered", "status:running", "assistant_text", "status:done"]);
    await expect(t.svc.answer("u1", s.id, q.id, {})).rejects.toBeInstanceOf(NotFoundError);
  });

  it("passes other tool calls to the permission handler", async () => {
    let decision: unknown;
    const permissions = vi.fn<PermissionHandler>(async () => ({ allow: false, message: "Not today." }));
    const t = setup(async function* (o) {
      decision = await o.canUseTool("Bash", { command: "rm -rf /workspace/uploads" }, { signal: new AbortController().signal } as never);
      yield { type: "assistant_text", id: "m", delta: "ok" };
    }, permissions);
    const s = await t.svc.create("u1");
    const done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "go", attachments: [] });
    await done;
    expect(permissions).toHaveBeenCalledWith({ sessionId: s.id, tool: "Bash", input: { command: "rm -rf /workspace/uploads" } });
    expect(decision).toEqual({ behavior: "deny", message: "Not today." });
  });

  it("reports an error if the sandbox dies mid-run", async () => {
    const t = setup(async function* (o) {
      yield { type: "assistant_text", id: "m", delta: "working" };
      await new Promise((r) => o.signal?.addEventListener("abort", r));
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    await t.svc.send("u1", s.id, { text: "go", attachments: [] });
    await vi.waitFor(() => expect(t.types(s.id)).toContain("assistant_text"));
    const errored = t.until(s.id, "error");
    await t.driver.crash(s.id);
    await errored;
  });

  it("after the sandbox is stopped for being idle, the next message resumes the conversation in a new one", async () => {
    const t = setup(say("hi there"));
    const s = await t.svc.create("u1");
    let done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "one", attachments: [] });
    await done;
    await t.sandboxes.stop(s.id); // what idle GC does
    done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "two", attachments: [] });
    await done;
    const starts = t.driver.hostMessages.filter((h) => h.msg.t === "start").map((h) => h.msg);
    expect(starts).toEqual([
      { t: "start", prompt: "one", config: {} },
      { t: "start", prompt: "two", resume: "sdk-abc", config: {} },
    ]);
    expect(t.driver.starts).toEqual([s.id, s.id]);
  });

  it("hides other users' sessions and deletes everything on delete", async () => {
    const t = setup(say("x"));
    const s = await t.svc.create("u1", "Mine");
    await expect(t.svc.detail("u2", s.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(t.svc.send("u2", s.id, { text: "x", attachments: [] })).rejects.toBeInstanceOf(NotFoundError);
    expect(await t.svc.list("u2")).toEqual([]);
    const done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "x", attachments: [] });
    await done;
    await t.svc.delete("u1", s.id);
    expect(await t.bus.replay(s.id, 0)).toEqual([]);
    expect(t.driver.destroyed).toEqual([s.id]);
    await expect(t.svc.detail("u1", s.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rename publishes session_updated", async () => {
    const t = setup(say("x"));
    const s = await t.svc.create("u1");
    t.watch(s.id);
    await t.svc.rename("u1", s.id, "Q3 report");
    expect(t.events.at(-1)!.event).toEqual({ type: "session_updated", title: "Q3 report" });
    expect((await t.svc.detail("u1", s.id)).title).toBe("Q3 report");
  });
});
