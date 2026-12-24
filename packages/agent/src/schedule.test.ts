import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@sf/shared";
import { Policy } from "./policy";
import { runAgent } from "./runtime";
import { timePrompt } from "./schedule";

const allow = async () => ({ behavior: "allow" as const });
async function optionsFor(extra: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const queryFn = vi.fn(async function* (_p: unknown) {});
  const out: AgentEvent[] = [];
  for await (const ev of runAgent({ prompt: "go", cwd: "/w", canUseTool: allow, queryFn: queryFn as never, ...extra })) out.push(ev);
  return (queryFn.mock.calls[0]![0] as { options: { tools: string[]; systemPrompt: string } }).options;
}

describe("unattended and scheduling", () => {
  it("an unattended run can't ask questions, and is told to finish reversible work and summarise", async () => {
    const o = await optionsFor({ unattended: true, scheduling: true });
    expect(o.tools).not.toContain("AskUserQuestion");
    expect(o.systemPrompt).toContain("This run was started by a schedule. Nobody is watching");
    expect(o.systemPrompt).not.toContain("use\n  schedule_create");
  });

  it("an interactive run keeps questions and gets the scheduling guidance when offered", async () => {
    const o = await optionsFor({ scheduling: true, timezone: "America/New_York" });
    expect(o.tools).toContain("AskUserQuestion");
    expect(o.systemPrompt).toContain("schedule_create");
    expect(o.systemPrompt).toContain("The person's time zone is America/New_York");
    expect(o.systemPrompt).not.toContain("Nobody is watching");
  });

  it("says the local time in the person's zone", () => {
    expect(timePrompt("America/New_York", new Date("2026-12-18T14:05:00Z"))).toContain("Friday, December 18, 2026 at 9:05 AM");
    expect(timePrompt("Not/AZone")).toBe("");
    expect(timePrompt(undefined)).toBe("");
  });

  it("creating a schedule always asks, and the card says what and when in words", () => {
    const r = new Policy().evaluate({
      tool: "mcp__sf__schedule_create",
      input: { name: "Weekly sales summary", cron: "40 8 * * 1-5", tz: "America/New_York", prompt: "Summarise yesterday's #sales in Slack and email it to me." },
      workspace: "/w",
    });
    expect(r).toMatchObject({
      tier: "ask",
      action: 'Create scheduled task "Weekly sales summary"',
      target: "Weekdays at 8:40 AM (New York)",
      detail: "Summarise yesterday's #sales in Slack and email it to me.",
    });
  });
});
