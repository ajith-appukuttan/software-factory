import { describe, expect, it, vi } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";
import { runAgent } from "./runtime";

const allow = async () => ({ behavior: "allow" as const });

function fakeQuery(messages: unknown[], opts: { throwAfter?: Error } = {}) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return vi.fn(async function* (_params: unknown) {
    for (const m of messages) yield m as SDKMessage;
    if (opts.throwAfter) throw opts.throwAfter;
  });
}

async function collect(gen: AsyncGenerator<AgentEvent>) {
  const out: AgentEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

const script = [
  { type: "system", subtype: "init", session_id: "sdk-123" },
  {
    type: "assistant",
    uuid: "m1",
    session_id: "sdk-123",
    parent_tool_use_id: null,
    message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
  },
  {
    type: "user",
    session_id: "sdk-123",
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "uploads" }] },
  },
  {
    type: "assistant",
    uuid: "m2",
    session_id: "sdk-123",
    parent_tool_use_id: null,
    message: { content: [{ type: "text", text: "Done." }] },
  },
  {
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "sdk-123",
    usage: { input_tokens: 10, output_tokens: 5 },
    total_cost_usd: 0.001,
  },
];

describe("runAgent", () => {
  it("streams events in order and ends with done", async () => {
    const onSession = vi.fn();
    const queryFn = fakeQuery(script);
    const evs = await collect(runAgent({ prompt: "go", cwd: "/tmp/ws", canUseTool: allow, onSession, queryFn }));

    expect(evs.map((e) => e.type)).toEqual(["status", "tool_call", "tool_result", "assistant_text", "usage", "status"]);
    expect(evs.at(-1)).toEqual({ type: "status", state: "done" });
    expect(onSession).toHaveBeenCalledOnce();
    expect(onSession).toHaveBeenCalledWith("sdk-123");
  });

  it("passes the working folder, tools and permission check to the SDK", async () => {
    const queryFn = fakeQuery([]);
    await collect(runAgent({ prompt: "go", cwd: "/tmp/ws", canUseTool: allow, queryFn, resume: "sdk-1" }));
    const { prompt, options } = queryFn.mock.calls[0]![0] as unknown as { prompt: string; options: Record<string, unknown> };
    expect(prompt).toBe("go");
    expect(options).toMatchObject({ cwd: "/tmp/ws", resume: "sdk-1", settingSources: [] });
    // The permission check is ours, passed through.
    const asked = vi.fn(allow);
    await collect(runAgent({ prompt: "go", cwd: "/tmp/ws", canUseTool: asked, queryFn }));
    const check = (queryFn.mock.calls[1]![0] as unknown as { options: { canUseTool: (t: string, i: object, o: object) => Promise<unknown> } }).options.canUseTool;
    await check("Write", { file_path: "a" }, { toolUseID: "t1" });
    expect(asked).toHaveBeenCalledWith("Write", { file_path: "a" }, { toolUseID: "t1" });
    expect(options).not.toHaveProperty("agents");
    expect(options.env).toMatchObject({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" });
    expect(options.tools).toEqual(["Read", "Write", "Edit", "Bash", "Glob", "Grep", "AskUserQuestion", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);
    expect(String(options.systemPrompt)).toContain("/tmp/ws/outputs");
  });

  it("emits task_update when the agent's checklist changes", async () => {
    const queryFn = fakeQuery([
      { type: "assistant", uuid: "m", session_id: "s", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "c1", name: "TaskCreate", input: { subject: "Read the data", description: "" } }] } },
      { type: "user", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "Task #1 created successfully: Read the data" }] } },
    ]);
    const evs = await collect(runAgent({ prompt: "go", cwd: "/tmp/ws", canUseTool: allow, queryFn }));
    expect(evs.map((e) => e.type)).toEqual(["status", "tool_call", "tool_result", "task_update", "status"]);
  });

  it("turns a thrown error into an error status instead of crashing", async () => {
    const queryFn = fakeQuery([], { throwAfter: new Error("invalid x-api-key") });
    const evs = await collect(runAgent({ prompt: "go", cwd: "/tmp/ws", canUseTool: allow, queryFn }));
    expect(evs.at(-1)).toEqual({ type: "status", state: "error", error: "invalid x-api-key" });
  });

  it("does not report done after an error result", async () => {
    const queryFn = fakeQuery([
      { type: "result", subtype: "error_during_execution", is_error: true, usage: { input_tokens: 1, output_tokens: 1 } },
    ]);
    const evs = await collect(runAgent({ prompt: "go", cwd: "/tmp/ws", canUseTool: allow, queryFn }));
    expect(evs.filter((e) => e.type === "status").map((e) => (e as { state: string }).state)).toEqual(["running", "error"]);
  });
});
