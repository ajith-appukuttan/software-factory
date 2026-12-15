import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, Envelope } from "@sf/shared";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { FakeRunnerDriver, gate, type ScriptedAgent } from "../test/fakeRunnerDriver";
import { NotFoundError } from "./errors";
import { MemoryAuditLog } from "../audit/log";
import { SessionService } from "./service";
import { MemorySessionStore } from "./store";

function setup(agent: ScriptedAgent, opts: { approvalTimeoutMs?: number } = {}) {
  const driver = new FakeRunnerDriver(agent);
  const bus = new EventBus(new MemoryEventStore());
  const sessions = new MemorySessionStore();
  const sandboxes = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" });
  const audit = new MemoryAuditLog();
  const svc = new SessionService({ sessions, bus, sandboxes, audit, textBatchMs: 5, approvalTimeoutMs: opts.approvalTimeoutMs });
  const events: Envelope[] = [];
  const watch = (id: string) => bus.subscribe(id, (e) => events.push(e));
  /** Resolves when the session reaches one of the given statuses. */
  const until = (id: string, ...states: string[]) =>
    new Promise<void>((resolve) => {
      const check = (e: Envelope) => e.event.type === "status" && states.includes(e.event.state) && (off(), resolve());
      const off = bus.subscribe(id, check);
    });
  const types = (id: string) => events.filter((e) => e.sessionId === id).map((e) => (e.event.type === "status" ? `status:${e.event.state}` : e.event.type));
  return { driver, bus, sessions, sandboxes, svc, audit, events, watch, until, types };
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
    expect(t.types(s.id)).toEqual(["user_message", "session_updated", "status:running", "tool_call", "tool_result", "assistant_text", "status:done"]);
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
    expect(t.types(s.id)).toEqual(["user_message", "session_updated", "status:running", "question", "status:waiting", "question_answered", "status:running", "assistant_text", "status:done"]);
    await expect(t.svc.answer("u1", s.id, q.id, {})).rejects.toBeInstanceOf(NotFoundError);
  });

  it("runs safe tool calls without asking and refuses writes outside the workspace", async () => {
    const decisions: unknown[] = [];
    const t = setup(async function* (o) {
      const ctx = { signal: new AbortController().signal } as never;
      decisions.push(await o.canUseTool("Read", { file_path: `${o.cwd}/uploads/a.csv` }, ctx));
      decisions.push(await o.canUseTool("Write", { file_path: "/etc/passwd", content: "x" }, ctx));
      yield { type: "assistant_text", id: "m", delta: "ok" };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "go", attachments: [] });
    await done;
    expect(decisions[0]).toMatchObject({ behavior: "allow" });
    expect(decisions[1]).toMatchObject({ behavior: "deny", message: expect.stringMatching(/^Not allowed: .*inside the workspace/) });
    expect(t.types(s.id)).not.toContain("approval_request");
    const audit = await t.audit.forSession(s.id);
    expect(audit.map((a) => [a.tool, a.tier, a.decision, a.decidedBy])).toEqual([
      ["Read", "auto", "allow", "policy"],
      ["Write", "never", "deny", "policy"],
    ]);
  });

  it("asks before a risky action, waits, and runs it once allowed", async () => {
    let decision: unknown;
    const t = setup(async function* (o) {
      decision = await o.canUseTool("Bash", { command: "rm uploads/old_draft.md" }, { signal: new AbortController().signal } as never);
      yield { type: "assistant_text", id: "m", delta: "Removed." };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const waiting = t.until(s.id, "waiting");
    await t.svc.send("u1", s.id, { text: "tidy up", attachments: [] });
    await waiting;
    const req = t.events.find((e) => e.event.type === "approval_request")!.event as Extract<AgentEvent, { type: "approval_request" }>;
    expect(req).toMatchObject({ action: "Delete or overwrite your uploaded files", target: "", detail: "rm uploads/old_draft.md" });
    expect((await t.svc.detail("u1", s.id)).pendingApprovals).toEqual([req.id]);

    const done = t.until(s.id, "done");
    await t.svc.approve("u1", s.id, req.id, true);
    await done;
    expect(decision).toMatchObject({ behavior: "allow" });
    expect(t.types(s.id)).toEqual(["user_message", "session_updated", "status:running", "approval_request", "status:waiting", "approval_decided", "status:running", "assistant_text", "status:done"]);
    expect(t.events.find((e) => e.event.type === "approval_decided")!.event).toMatchObject({ allow: true, by: "user" });
    const audit = await t.audit.forSession(s.id);
    expect(audit).toMatchObject([{ tool: "Bash", tier: "ask", decision: "allow", decidedBy: "user", approvalId: req.id }]);
    await expect(t.svc.approve("u1", s.id, req.id, true)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("a declined action is refused and the agent is told not to retry", async () => {
    let decision: unknown;
    const t = setup(async function* (o) {
      decision = await o.canUseTool("mcp__gmail__send_email", { to: "dana@acme.com", subject: "Q3" }, { signal: new AbortController().signal } as never);
      yield { type: "assistant_text", id: "m", delta: "Okay." };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const waiting = t.until(s.id, "waiting");
    await t.svc.send("u1", s.id, { text: "email dana", attachments: [] });
    await waiting;
    const req = t.events.find((e) => e.event.type === "approval_request")!.event as Extract<AgentEvent, { type: "approval_request" }>;
    expect(req).toMatchObject({ action: "Send email in Gmail", target: "dana@acme.com" });
    const done = t.until(s.id, "done");
    await t.svc.approve("u1", s.id, req.id, false);
    await done;
    expect(decision).toMatchObject({ behavior: "deny", message: expect.stringMatching(/^Declined by the person/) });
  });

  it("an unanswered approval times out as declined", async () => {
    let decision: unknown;
    const t = setup(async function* (o) {
      decision = await o.canUseTool("Mystery", {}, { signal: new AbortController().signal } as never);
      yield { type: "assistant_text", id: "m", delta: "ok" };
    }, { approvalTimeoutMs: 50 });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const done = t.until(s.id, "done");
    await t.svc.send("u1", s.id, { text: "go", attachments: [] });
    await done;
    expect(decision).toMatchObject({ behavior: "deny", message: expect.stringMatching(/^Declined: no one approved this in time/) });
    expect(t.events.find((e) => e.event.type === "approval_decided")!.event).toMatchObject({ allow: false, by: "timeout" });
  });

  it("stopping declines a pending approval", async () => {
    const t = setup(async function* (o) {
      await o.canUseTool("Mystery", {}, { signal: new AbortController().signal } as never);
      await new Promise((r) => (o.signal?.aborted ? r(null) : o.signal?.addEventListener("abort", r)));
      yield { type: "status", state: "idle" };
    });
    const s = await t.svc.create("u1");
    t.watch(s.id);
    const waiting = t.until(s.id, "waiting");
    await t.svc.send("u1", s.id, { text: "go", attachments: [] });
    await waiting;
    const idle = t.until(s.id, "idle");
    await t.svc.stop("u1", s.id);
    await idle;
    expect(t.events.find((e) => e.event.type === "approval_decided")!.event).toMatchObject({ allow: false, by: "stopped" });
    expect((await t.svc.detail("u1", s.id)).pendingApprovals).toEqual([]);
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
