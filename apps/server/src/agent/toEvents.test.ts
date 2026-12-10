import { describe, expect, it } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { SUMMARY_MAX, summarise, toEvents } from "./toEvents";

const as = (m: unknown) => m as SDKMessage;
const all = (m: unknown) => [...toEvents(as(m))];

describe("toEvents", () => {
  it("maps assistant text and tool_use blocks", () => {
    const evs = all({
      type: "assistant",
      uuid: "m1",
      session_id: "s1",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "text", text: "Reading the file." },
          { type: "tool_use", id: "tu1", name: "Read", input: { file_path: "uploads/a.csv" } },
        ],
      },
    });
    expect(evs).toEqual([
      { type: "assistant_text", id: "m1", delta: "Reading the file." },
      { type: "tool_call", id: "tu1", name: "Read", input: { file_path: "uploads/a.csv" } },
    ]);
  });

  it("maps tool results, including errors", () => {
    const evs = all({
      type: "user",
      session_id: "s1",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu1", content: "a,b\n1,2" },
          { type: "tool_result", tool_use_id: "tu2", content: [{ type: "text", text: "boom" }], is_error: true },
        ],
      },
    });
    expect(evs).toEqual([
      { type: "tool_result", id: "tu1", ok: true, summary: "a,b\n1,2" },
      { type: "tool_result", id: "tu2", ok: false, summary: "boom" },
    ]);
  });

  it("ignores plain user text", () => {
    expect(all({ type: "user", message: { role: "user", content: "hi" }, parent_tool_use_id: null })).toEqual([]);
  });

  it("reports usage on success and an error status on failure", () => {
    const usage = { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 };
    expect(all({ type: "result", subtype: "success", is_error: false, usage, total_cost_usd: 0.01 })).toEqual([
      { type: "usage", inputTokens: 150, outputTokens: 20, costUsd: 0.01 },
    ]);
    const failed = all({ type: "result", subtype: "error_max_turns", is_error: true, usage, total_cost_usd: 0.02 });
    expect(failed[1]).toMatchObject({ type: "status", state: "error" });
  });

  it("ignores system messages", () => {
    expect(all({ type: "system", subtype: "init", session_id: "s1" })).toEqual([]);
  });
});

describe("summarise", () => {
  it("cuts long output and says how much was cut", () => {
    const s = summarise("x".repeat(SUMMARY_MAX + 10));
    expect(s.endsWith("… (10 more chars)")).toBe(true);
  });
  it("handles objects and null", () => {
    expect(summarise({ a: 1 })).toBe('{"a":1}');
    expect(summarise(null)).toBe("");
  });
});
