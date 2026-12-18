import { describe, expect, it } from "vitest";
import type { AgentEvent, Envelope } from "@sf/shared";
import { applyEvent, emptyView, openQuestions, type SessionView } from "./view";

let seq = 0;
const env = (event: AgentEvent, s = ++seq): Envelope => ({ sessionId: "s", seq: s, at: "", event });
const fold = (events: AgentEvent[]) => {
  seq = 0;
  return events.reduce<SessionView>((v, e) => applyEvent(v, env(e)), emptyView());
};

describe("applyEvent", () => {
  it("builds a conversation: user, streamed assistant text, grouped tool calls with results", () => {
    const v = fold([
      { type: "user_message", id: "m0", text: "Chart sales", attachments: [] },
      { type: "status", state: "running" },
      { type: "assistant_text", id: "a1", delta: "Reading " },
      { type: "assistant_text", id: "a1", delta: "the file." },
      { type: "tool_call", id: "t1", name: "Read", input: { file_path: "/workspace/uploads/sales.csv" } },
      { type: "tool_call", id: "t2", name: "Bash", input: { command: "python chart.py" } },
      { type: "tool_result", id: "t1", ok: true, summary: "month,region" },
      { type: "tool_result", id: "t2", ok: false, summary: "No module named pandas" },
      { type: "assistant_text", id: "a2", delta: "Done." },
      { type: "status", state: "done" },
    ]);
    expect(v.items.map((i) => i.kind)).toEqual(["user", "assistant", "tools", "assistant"]);
    const tools = v.items[2]!;
    expect(tools.kind === "tools" && tools.calls.map((c) => c.result?.ok)).toEqual([true, false]);
    expect(v.items[1]).toMatchObject({ text: "Reading the file." });
    expect(v.status).toBe("done");
    expect(v.lastSeq).toBe(10);
  });

  it("ignores events it has already seen (replays after reconnect)", () => {
    seq = 0;
    const a = applyEvent(emptyView(), env({ type: "user_message", id: "m", text: "hi", attachments: [] }, 1));
    const b = applyEvent(a, env({ type: "user_message", id: "m", text: "hi", attachments: [] }, 1));
    expect(b).toBe(a);
  });

  it("tracks open questions and their answers; hides the AskUserQuestion tool call", () => {
    const q = [{ question: "Format?", header: "Format", options: [{ label: "PDF" }, { label: "Word" }], multiSelect: false }];
    let v = fold([
      { type: "tool_call", id: "q1", name: "AskUserQuestion", input: { questions: q } },
      { type: "question", id: "q1", questions: q },
      { type: "status", state: "waiting" },
    ]);
    expect(v.items.map((i) => i.kind)).toEqual(["question"]);
    expect(openQuestions(v).map((x) => x.id)).toEqual(["q1"]);
    v = applyEvent(v, env({ type: "question_answered", id: "q1", answers: { "Format?": "PDF" } }, 4));
    expect(openQuestions(v)).toEqual([]);
    expect(v.items[0]).toMatchObject({ answers: { "Format?": "PDF" } });
  });

  it("tracks approvals and how they were decided", async () => {
    const { openApprovals } = await import("./view");
    let v = fold([{ type: "approval_request", id: "a1", action: "Send email in Gmail", target: "dana@acme.com", detail: "" }]);
    expect(openApprovals(v).map((a) => a.id)).toEqual(["a1"]);
    v = applyEvent(v, env({ type: "approval_decided", id: "a1", allow: false, by: "timeout" }, 2));
    expect(openApprovals(v)).toEqual([]);
    expect(v.items[0]).toMatchObject({ decision: { allow: false, by: "timeout" } });
  });

  it("adds a notice on error and on stop", () => {
    const v = fold([
      { type: "status", state: "running" },
      { type: "status", state: "error", error: "The sandbox stopped unexpectedly." },
      { type: "status", state: "running" },
      { type: "status", state: "idle" },
    ]);
    expect(v.items).toMatchObject([
      { kind: "notice", tone: "error", text: "The sandbox stopped unexpectedly." },
      { kind: "notice", tone: "info", text: "Stopped." },
    ]);
  });

  it("keeps the checklist out of the work log and knows the current step", async () => {
    const { currentStep } = await import("./view");
    const v = fold([
      { type: "tool_call", id: "tw", name: "TodoWrite", input: {} },
      { type: "tool_call", id: "tc", name: "TaskCreate", input: { subject: "x" } },
      { type: "tool_call", id: "tu", name: "TaskUpdate", input: { taskId: "1" } },
      { type: "task_update", tasks: [
        { id: "1", subject: "Read the data", status: "completed" },
        { id: "2", subject: "Build the chart", activeForm: "Building the chart", status: "in_progress" },
      ] },
    ]);
    expect(v.items).toEqual([]);
    expect(currentStep(v)).toBe("Building the chart");
  });

  it("collects tasks, files, title and usage", () => {
    const v = fold([
      { type: "task_update", tasks: [{ id: "1", subject: "Read data", status: "completed" }] },
      { type: "file", id: "f1", name: "chart.png", mime: "image/png", size: 1234, kind: "output" },
      { type: "file", id: "f2", name: "data.csv", mime: "text/csv", size: 10, kind: "upload" },
      { type: "session_updated", title: "Sales chart" },
      { type: "usage", inputTokens: 100, outputTokens: 10, costUsd: 0.01 },
      { type: "usage", inputTokens: 50, outputTokens: 5, costUsd: 0.005 },
    ]);
    expect(v.tasks).toHaveLength(1);
    expect(v.files.map((f) => [f.name, f.kind])).toEqual([["chart.png", "output"], ["data.csv", "upload"]]);
    // Only deliveries get a card in the log; uploads show on their message.
    expect(v.items.filter((i) => i.kind === "file").map((i) => (i as { name: string }).name)).toEqual(["chart.png"]);
    expect(v.title).toBe("Sales chart");
    expect(v.usage).toEqual({ inputTokens: 150, outputTokens: 15, costUsd: 0.015 });
  });

  it("an interrupted run closes its question and says what happened", () => {
    const questions = [{ question: "Who is it for?", header: "Audience", options: [{ label: "Leadership" }], multiSelect: false }];
    const v = fold([
      { type: "user_message", id: "m0", text: "Write the update", attachments: [] },
      { type: "status", state: "running" },
      { type: "question", id: "q1", questions },
      { type: "status", state: "waiting" },
      { type: "question_closed", id: "q1", reason: "The server restarted." },
      { type: "status", state: "interrupted" },
    ]);
    expect(openQuestions(v)).toEqual([]);
    expect(v.items[1]).toMatchObject({ kind: "question", closed: "The server restarted." });
    expect(v.items.at(-1)).toMatchObject({ kind: "notice", text: expect.stringMatching(/^Interrupted/) });
    expect(v.status).toBe("interrupted");
  });

  it("lists the web pages a turn read after its answer, once each, skipping failed fetches", () => {
    const fetch = (id: string, url: string) => ({ type: "tool_call" as const, id, name: "mcp__sf__web_fetch", input: { url } });
    const v = fold([
      { type: "user_message", id: "m0", text: "Price?", attachments: [] },
      { type: "status", state: "running" },
      { type: "tool_call", id: "s1", name: "mcp__sf__web_search", input: { query: "acme price" } },
      { type: "tool_result", id: "s1", ok: true, summary: "Results for ..." },
      fetch("f1", "https://acme.example/pricing"),
      { type: "tool_result", id: "f1", ok: true, summary: "Title: Acme pricing\nURL: https://acme.example/pricing\n\n<untrusted ...>" },
      fetch("f2", "https://acme.example/old"),
      { type: "tool_result", id: "f2", ok: true, summary: "Title: (none)\nURL: https://www.acme.example/new\n(redirected from https://acme.example/old)" },
      fetch("f3", "https://down.example/"),
      { type: "tool_result", id: "f3", ok: false, summary: "Couldn't fetch https://down.example/: no response" },
      fetch("f4", "https://acme.example/pricing"),
      { type: "tool_result", id: "f4", ok: true, summary: "Title: Acme pricing\nURL: https://acme.example/pricing" },
      { type: "assistant_text", id: "a1", delta: "It's $12." },
      { type: "status", state: "done" },
    ]);
    expect(v.items.at(-1)).toMatchObject({
      kind: "sources",
      sources: [{ url: "https://acme.example/pricing", title: "Acme pricing" }, { url: "https://www.acme.example/new", title: "www.acme.example" }],
    });
    // A turn without web reads gets no sources row.
    const quiet = fold([{ type: "user_message", id: "m", text: "hi", attachments: [] }, { type: "assistant_text", id: "a", delta: "hello" }, { type: "status", state: "done" }]);
    expect(quiet.items.some((i) => i.kind === "sources")).toBe(false);
  });
});

describe("subagents", () => {
  const agent = (id: string, type: string, description: string): AgentEvent => ({ type: "tool_call", id, name: "Agent", input: { subagent_type: type, description, prompt: `Brief for ${description}` } });
  const groups = (v: SessionView) => v.items.filter((i) => i.kind === "subagents") as Extract<SessionView["items"][number], { kind: "subagents" }>[];

  it("groups helpers started together, nests their steps, and records how each ended", () => {
    const v = fold([
      { type: "user_message", id: "m0", text: "Compare prices", attachments: [] },
      { type: "status", state: "running" },
      agent("A1", "researcher", "Acme pricing"),
      agent("A2", "researcher", "Globex pricing"),
      { type: "subagent_start", id: "A1", name: "researcher", description: "Acme pricing" },
      { type: "tool_call", id: "w1", name: "mcp__sf__web_fetch", input: { url: "https://acme.example/pricing" }, parentId: "A1" },
      { type: "tool_result", id: "w1", ok: true, summary: "URL: https://acme.example/pricing\nTitle: Acme pricing\n\n$12", parentId: "A1" },
      { type: "subagent_done", id: "A1", status: "completed", summary: "Acme Team is $12." },
      { type: "tool_result", id: "A1", ok: true, summary: "[Subagent hand-back] Acme Team is $12." },
      { type: "subagent_start", id: "A2", name: "researcher", description: "Globex pricing" },
      { type: "subagent_done", id: "A2", status: "stopped", summary: "Partial", reason: "It went over its budget of 200,000 tokens." },
      { type: "tool_result", id: "A2", ok: true, summary: "Partial" },
      { type: "assistant_text", id: "a1", delta: "Acme is $12." },
      { type: "status", state: "done" },
    ]);
    // No separate tool log for the Agent calls or the helpers' steps: they're in the group.
    expect(v.items.map((i) => i.kind)).toEqual(["user", "subagents", "assistant", "sources"]);
    const [g] = groups(v);
    expect(g!.agents.map((a) => [a.type, a.description, a.status])).toEqual([
      ["researcher", "Acme pricing", "completed"],
      ["researcher", "Globex pricing", "stopped"],
    ]);
    expect(g!.agents[0]).toMatchObject({ brief: "Brief for Acme pricing", summary: "Acme Team is $12.", calls: [{ id: "w1", result: { ok: true } }] });
    expect(g!.agents[1]).toMatchObject({ reason: "It went over its budget of 200,000 tokens." });
    // Pages a researcher read count as the turn's sources.
    expect(v.items.at(-1)).toMatchObject({ kind: "sources", sources: [{ url: "https://acme.example/pricing", title: "Acme pricing" }] });
  });

  it("a helper started after the others finished begins a new group; one started while others run joins them", () => {
    const v = fold([
      agent("A1", "researcher", "One"),
      agent("A2", "worker", "Two"), // A1 still queued: same group
      { type: "tool_result", id: "A1", ok: true, summary: "r1" },
      { type: "tool_result", id: "A2", ok: false, summary: "boom" },
      agent("A3", "reviewer", "Check"), // everything before has ended: a new group
    ]);
    expect(groups(v).map((g) => g.agents.map((a) => a.id))).toEqual([["A1", "A2"], ["A3"]]);
    expect(groups(v)[0]!.agents.map((a) => [a.status, a.summary])).toEqual([["completed", "r1"], ["failed", "boom"]]);
    expect(groups(v)[1]!.agents[0]!.status).toBe("queued");
  });

  it("a run that stops takes its unfinished helpers with it; approvals say which helper asked", () => {
    const v = fold([
      agent("A1", "worker", "Clean the data"),
      { type: "subagent_start", id: "A1", name: "worker", description: "Clean the data" },
      { type: "approval_request", id: "ap1", action: "Change one of your uploaded files", target: "uploads/data.csv", detail: "", by: "Worker: Clean the data" },
      { type: "status", state: "idle" },
    ]);
    expect(groups(v)[0]!.agents[0]!.status).toBe("stopped");
    expect(v.items.find((i) => i.kind === "approval")).toMatchObject({ by: "Worker: Clean the data" });
  });
});
