import { describe, expect, it, vi } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";
import { runAgent, subagentOf } from "./runtime";
import { SubagentSlots, subagentDefinitions, subagentLabel } from "./subagents";
import { newEventContext, toEvents } from "./toEvents";

const allow = async () => ({ behavior: "allow" as const });
const msgs = (m: unknown[]) => m as SDKMessage[];
async function collect(gen: AsyncGenerator<AgentEvent>) {
  const out: AgentEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

/** A recorded run (shapes from the SDK, trimmed): the main agent starts two researchers. */
const run = msgs([
  { type: "system", subtype: "init", session_id: "s" },
  { type: "assistant", uuid: "m1", session_id: "s", parent_tool_use_id: null, message: { content: [
    { type: "tool_use", id: "A1", name: "Agent", input: { subagent_type: "researcher", description: "Acme pricing", prompt: "…" } },
    { type: "tool_use", id: "A2", name: "Agent", input: { subagent_type: "researcher", description: "Globex pricing", prompt: "…" } },
  ] } },
  { type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "A1", description: "Acme pricing", subagent_type: "researcher", task_type: "local_agent", session_id: "s" },
  { type: "system", subtype: "task_started", task_id: "t2", tool_use_id: "A2", description: "Globex pricing", subagent_type: "researcher", task_type: "local_agent", session_id: "s" },
  { type: "user", session_id: "s", parent_tool_use_id: "A1", message: { role: "user", content: [{ type: "text", text: "Find Acme's prices" }] } },
  { type: "assistant", uuid: "x1", session_id: "s", parent_tool_use_id: "A1", message: { content: [
    { type: "text", text: "Let me search." },
    { type: "tool_use", id: "w1", name: "mcp__sf__web_search", input: { query: "acme pricing" } },
  ] } },
  { type: "system", subtype: "task_progress", task_id: "t1", tool_use_id: "A1", description: "Searching", usage: { total_tokens: 900, tool_uses: 1, duration_ms: 5 }, session_id: "s" },
  { type: "user", session_id: "s", parent_tool_use_id: "A1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "w1", content: "results" }] } },
  { type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "A1", status: "completed", output_file: "/x", summary: "Acme Team is $12.", session_id: "s" },
  { type: "user", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "A1", content: "[Subagent hand-back] Acme Team is $12." }] } },
  { type: "system", subtype: "task_notification", task_id: "t2", tool_use_id: "A2", status: "failed", output_file: "/x", summary: "", session_id: "s" },
  { type: "user", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "A2", content: "error", is_error: true }] } },
  { type: "system", subtype: "task_notification", task_id: "bash1", status: "completed", output_file: "/x", summary: "a shell task", session_id: "s" },
  { type: "assistant", uuid: "m2", session_id: "s", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Acme costs $12." }] } },
]);

describe("subagent events", () => {
  it("nest a subagent's steps under its Agent call, with start and done, and leave out its own text", () => {
    const ctx = newEventContext();
    const evs = run.flatMap((m) => [...toEvents(m, ctx)]);
    expect(evs).toEqual([
      { type: "tool_call", id: "A1", name: "Agent", input: { subagent_type: "researcher", description: "Acme pricing", prompt: "…" } },
      { type: "tool_call", id: "A2", name: "Agent", input: { subagent_type: "researcher", description: "Globex pricing", prompt: "…" } },
      { type: "subagent_start", id: "A1", name: "researcher", description: "Acme pricing" },
      { type: "subagent_start", id: "A2", name: "researcher", description: "Globex pricing" },
      { type: "tool_call", id: "w1", name: "mcp__sf__web_search", input: { query: "acme pricing" }, parentId: "A1" },
      { type: "tool_result", id: "w1", ok: true, summary: "results", parentId: "A1" },
      { type: "subagent_done", id: "A1", status: "completed", summary: "Acme Team is $12." },
      { type: "tool_result", id: "A1", ok: true, summary: "[Subagent hand-back] Acme Team is $12." },
      { type: "subagent_done", id: "A2", status: "failed" },
      { type: "tool_result", id: "A2", ok: false, summary: "error" },
      { type: "assistant_text", id: "m2", delta: "Acme costs $12." },
    ]);
  });

  it("keep subagents' steps out of the main plan", async () => {
    const withTask = msgs([
      { type: "assistant", uuid: "x", session_id: "s", parent_tool_use_id: "A1", message: { content: [{ type: "tool_use", id: "c1", name: "TaskCreate", input: { subject: "Sub step", description: "" } }] } },
      { type: "user", session_id: "s", parent_tool_use_id: "A1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "Task #1 created successfully: Sub step" }] } },
    ]);
    const evs = await collect(runAgent({ prompt: "go", cwd: "/w", canUseTool: allow, subagents: {}, queryFn: async function* () { yield* withTask; } }));
    expect(evs.map((e) => e.type)).not.toContain("task_update");
  });
});

describe("runAgent with subagents", () => {
  it("offers the Agent tool, the subagent types, the guidance, and the queue hooks", async () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const queryFn = vi.fn(async function* (_p: unknown) {});
    await collect(runAgent({ prompt: "go", cwd: "/w", canUseTool: allow, web: true, subagents: { fastModel: "claude-haiku-5-5" }, queryFn }));
    const { options } = queryFn.mock.calls[0]![0] as unknown as { options: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(options.tools).toContain("Agent");
    expect(Object.keys(options.agents).sort()).toEqual(["researcher", "reviewer", "worker"]);
    expect(options.agents.researcher.model).toBe("claude-haiku-5-5");
    expect(options.agents.reviewer.model).toBe("inherit");
    expect(String(options.systemPrompt)).toContain("start a researcher");
    expect(Object.keys(options.hooks)).toEqual(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);
    expect(options.hooks.PreToolUse[0].matcher).toBe("Agent");
  });

  it("tells the permission check which subagent asked", async () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const asked = vi.fn(async (_t: string, _i: object, _o: unknown) => ({ behavior: "allow" as const }));
    let check: ((t: string, i: object, o: object) => Promise<unknown>) | undefined;
    const queryFn = vi.fn(async function* (p: { options: { canUseTool: typeof check } }) {
      check = p.options.canUseTool;
      yield run[2]!; // task_started t1
    });
    await collect(runAgent({ prompt: "go", cwd: "/w", canUseTool: asked, subagents: {}, queryFn: queryFn as never }));
    await check!("Write", { file_path: "a" }, { toolUseID: "x", agentID: "t1" });
    await check!("Write", { file_path: "b" }, { toolUseID: "y" });
    expect(subagentOf(asked.mock.calls[0]![2])).toBe("Researcher: Acme pricing");
    expect(subagentOf(asked.mock.calls[1]![2])).toBeUndefined();
  });

  it("stops a subagent that goes over its token budget, counting each model response once, and says why", async () => {
    const stopTask = vi.fn(async () => {});
    const reply = (id: string, input: number, output: number) => ({
      type: "assistant", uuid: `u-${id}-${output}`, session_id: "s", parent_tool_use_id: "A1",
      message: { id, usage: { input_tokens: input, output_tokens: output }, content: [{ type: "tool_use", id: `t-${id}-${output}`, name: "mcp__sf__web_search", input: {} }] },
    });
    const over = msgs([
      run[2],
      reply("r1", 300, 10),
      reply("r1", 300, 50), // same response again (streamed in parts): counted once, at its final usage
      reply("r2", 400, 50), // 350 + 450 = 800: under 1,000
      { ...reply("x", 5000, 5), parent_tool_use_id: "OTHER" }, // another subagent's spend isn't this one's
      reply("r3", 300, 20), // 1,120: over
      reply("r4", 300, 20),
      { type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "A1", status: "stopped", output_file: "/x", summary: "Partial notes", session_id: "s" },
    ]);
    const queryFn = () => Object.assign((async function* () { yield* over; })(), { stopTask });
    const evs = await collect(runAgent({ prompt: "go", cwd: "/w", canUseTool: allow, subagents: { tokenBudget: 1000 }, queryFn: queryFn as never }));
    expect(stopTask).toHaveBeenCalledTimes(1);
    expect(stopTask).toHaveBeenCalledWith("t1");
    expect(evs).toContainEqual({ type: "subagent_done", id: "A1", status: "stopped", summary: "Partial notes", reason: "It went over its budget of 1,000 tokens." });
  });
});

describe("subagent definitions", () => {
  it("no subagent can start subagents, send files, browse or use the person's apps; the reviewer can't write", () => {
    const defs = subagentDefinitions({ web: true, skills: ["xlsx"] });
    for (const [name, d] of Object.entries(defs)) {
      expect(d.tools, name).not.toContain("Agent");
      expect(d.tools!.filter((t) => /send_file|browser|suggest_connector/.test(t)), name).toEqual([]);
      expect(d.tools!.filter((t) => t.startsWith("mcp__") && !t.startsWith("mcp__sf__web_")), name).toEqual([]);
      expect(d.maxTurns, name).toBeGreaterThan(0);
    }
    expect(defs.reviewer!.tools).not.toContain("Write");
    expect(defs.reviewer!.tools).not.toContain("Edit");
    expect(defs.worker!.skills).toEqual(["xlsx"]);
  });

  it("without web tools there's no researcher, and the reviewer can't fetch pages", () => {
    const defs = subagentDefinitions({ web: false });
    expect(Object.keys(defs).sort()).toEqual(["reviewer", "worker"]);
    expect(defs.reviewer!.tools).not.toContain("mcp__sf__web_fetch");
  });

  it("labels", () => {
    expect(subagentLabel("researcher", "Acme pricing")).toBe("Researcher: Acme pricing");
    expect(subagentLabel(undefined, undefined)).toBe("Helper");
  });
});

describe("SubagentSlots", () => {
  it("8 requested → 5 run, 3 queue; each release lets the next one in, in order", async () => {
    const slots = new SubagentSlots(5);
    const started: string[] = [];
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    ids.forEach((id) => void slots.acquire(id).then(() => started.push(id)));
    await Promise.resolve();
    expect(started).toEqual(["a", "b", "c", "d", "e"]);
    expect([slots.active, slots.queued]).toEqual([5, 3]);
    slots.release("b");
    slots.release("b"); // twice is harmless
    await Promise.resolve();
    expect(started).toEqual(["a", "b", "c", "d", "e", "f"]);
    slots.release("h"); // still queued: just leaves the queue
    slots.release("a");
    await Promise.resolve();
    expect(started).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    expect([slots.active, slots.queued]).toEqual([5, 0]);
  });

  it("a stopped run lets every waiter go", async () => {
    const slots = new SubagentSlots(1);
    const ac = new AbortController();
    await slots.acquire("a");
    let b = false, c = false;
    void slots.acquire("b", ac.signal).then(() => (b = true));
    void slots.acquire("c").then(() => (c = true));
    ac.abort();
    await Promise.resolve();
    expect([b, c]).toEqual([true, false]);
    slots.abort();
    await Promise.resolve();
    expect(c).toBe(true);
  });
});
