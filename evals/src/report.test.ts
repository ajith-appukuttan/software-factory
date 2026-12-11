import { describe, expect, it } from "vitest";
import { compareRuns } from "./compare";
import { median, printSummary, summarise } from "./report";
import type { RunFile, TaskResult } from "./types";

const r = (id: string, pass: boolean, ms = 1000, extra: Partial<TaskResult> = {}): TaskResult => ({
  id, repeat: 1, status: "ok", pass, checks: pass ? [] : [{ name: "x", pass: false }], ms, toolCalls: 0, blocked: [],
  inputTokens: 0, outputTokens: 0, costUsd: 0.1, ...extra,
});

describe("report", () => {
  it("median", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBe(0);
  });
  it("summarises repeats as a pass rate", () => {
    const s = summarise([r("a", true), r("a", false, 1000, { repeat: 2 }), r("b", true)]);
    expect(s.tasks.find((t) => t.id === "a")!.passRate).toBe(0.5);
    expect(s.passRate).toBe(0.75);
    expect(printSummary([r("a", true), r("b", false)])).toContain("1/2 tasks passed");
  });
  it("compares two runs", () => {
    const run = (results: TaskResult[]): RunFile => ({ startedAt: "t", gitSha: "abc", model: "m", results });
    const out = compareRuns(run([r("a", false), r("b", true)]), run([r("a", true), r("b", true)]));
    expect(out).toMatch(/a\s+0%\s+100%\s+▲ better/);
  });
});
