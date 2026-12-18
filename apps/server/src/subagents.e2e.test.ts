/**
 * Subagents end to end, no API key: the real runner and Agent SDK, a fake model. The main agent starts seven
 * researchers in one turn (five run at once, two wait), then a worker whose overwrite of an upload needs the
 * person's yes (the card says which worker asked), then a reviewer that has no way to write.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AgentEvent } from "@sf/shared";
import { WebFetcher, WebTools, type SearchProvider } from "@sf/webtools";
import { MemoryAuditLog } from "./audit/log";
import { EventBus } from "./events/bus";
import { MemoryEventStore } from "./events/store";
import { createSandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";
import { startFakeModel } from "./test/fakeModel";

const COMPANIES = ["Acme", "Globex", "Initech", "Umbrella", "Hooli", "Stark", "Wayne"];
const search: SearchProvider = { name: "fake", search: async (q) => [{ title: `${q} result`, url: "https://example.com/", snippet: `About ${q}` }] };
const fetcher = new WebFetcher();

const dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-sub-e2e-"));
/** Tool names offered to each kind of conversation, from the requests the model saw. */
const offered: Record<string, string[]> = {};
const model = await startFakeModel(
  (body) => {
    if (!(body.tools as unknown[] | undefined)?.length) return { text: "ok" };
    const system = JSON.stringify(body.system ?? "");
    const msgs = JSON.stringify(body.messages);
    const results = (msgs.match(/"tool_result"/g) ?? []).length;
    const kind = system.includes("You are Software Factory") ? "main" : system.includes("You research one question") ? "researcher" : system.includes("You review a deliverable") ? "reviewer" : system.includes("Do exactly the task") ? "worker" : "other";
    offered[kind] ??= (body.tools as { name: string }[]).map((t) => t.name);
    switch (kind) {
      case "main":
        if (results === 0)
          return { toolUses: COMPANIES.map((c) => ({ name: "Agent", input: { subagent_type: "researcher", description: `${c} pricing`, prompt: `Find ${c}'s list prices.` } })) };
        if (results === COMPANIES.length)
          return { toolUse: { name: "Agent", input: { subagent_type: "worker", description: "Clean the data", prompt: "Rewrite uploads/data.csv without blank lines." } } };
        if (results === COMPANIES.length + 1)
          return { toolUse: { name: "Agent", input: { subagent_type: "reviewer", description: "Check the table", prompt: "Check outputs/prices.md." } } };
        return { text: "Here are the prices for all seven companies." };
      case "researcher": {
        const who = /Find (\w+)'s list prices/.exec(msgs)?.[1] ?? "?";
        return results === 0 ? { toolUse: { name: "mcp__sf__web_search", input: { query: `${who} pricing` } } } : { text: `${who}: $10 per seat.` };
      }
      case "worker":
        return results === 0 ? { toolUse: { name: "Write", input: { file_path: "uploads/data.csv", content: "a,b\n1,2\n" } } } : { text: "Rewrote uploads/data.csv." };
      case "reviewer":
        return results === 0 ? { toolUse: { name: "Read", input: { file_path: "uploads/data.csv" } } } : { text: "No problems found." };
      default:
        return { text: "?" };
    }
  },
  { delayMs: 150 },
);
const stack = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir });

afterAll(async () => {
  await stack.close();
  await model.close();
  await fetcher.close();
  await rm(dataDir, { recursive: true, force: true });
}, 60_000);

describe("subagents end to end", () => {
  it("runs researchers in parallel (five at a time), asks for a worker's risky step naming it, and keeps the reviewer read-only", async () => {
    const bus = new EventBus(new MemoryEventStore());
    const audit = new MemoryAuditLog();
    const svc = new SessionService({
      sessions: new MemorySessionStore(), bus, audit, sandboxes: stack.manager, model: "claude-fake",
      hostTools: new WebTools({ fetcher, search }), subagents: { enabled: true },
    });
    const s = await svc.create("local", "Prices");
    const done = new Promise<void>((resolve) => bus.subscribe(s.id, (e) => e.event.type === "status" && ["done", "error"].includes(e.event.state) && resolve()));
    const approvals: { id: string; by?: string; action: string }[] = [];
    bus.subscribe(s.id, (e) => {
      if (e.event.type === "approval_request") {
        approvals.push(e.event);
        void svc.approve("local", s.id, e.event.id, true);
      }
    });
    await svc.send("local", s.id, { text: "Compare the list prices of seven companies.", attachments: [] });
    await done;

    const events = (await bus.replay(s.id, 0)).map((e) => e.event as AgentEvent);
    expect(events.at(-1)).toMatchObject({ type: "status", state: "done" });
    const agentCalls = events.filter((e): e is Extract<AgentEvent, { type: "tool_call" }> => e.type === "tool_call" && e.name === "Agent");
    expect(agentCalls).toHaveLength(9);

    // Seven researchers: never more than five at once; each did its search, nested under its own call.
    let running = 0, peak = 0;
    for (const e of events) {
      if (e.type === "subagent_start") peak = Math.max(peak, ++running);
      if (e.type === "subagent_done") running--;
    }
    expect(peak).toBe(5);
    const starts = events.filter((e) => e.type === "subagent_start");
    expect(starts).toHaveLength(9);
    for (const call of agentCalls.slice(0, 7)) {
      const nested = events.filter((e) => e.type === "tool_call" && e.parentId === call.id);
      expect(nested.map((e) => (e as { name: string }).name), call.id).toEqual(["mcp__sf__web_search"]);
      expect(events.find((e) => e.type === "tool_result" && e.parentId === call.id), call.id).toMatchObject({ ok: true });
      expect(events.find((e) => e.type === "subagent_done" && e.id === call.id), call.id).toMatchObject({ status: "completed", summary: expect.stringMatching(/\$10 per seat/) });
    }
    // The main agent got every report back before it answered (nothing ran in the background).
    const answer = events.findIndex((e) => e.type === "assistant_text" && e.delta.includes("all seven"));
    const lastResult = events.findLastIndex((e) => e.type === "tool_result" && !e.parentId);
    expect(lastResult).toBeGreaterThan(-1);
    expect(answer).toBeGreaterThan(lastResult);
    // A subagent's own words aren't in the conversation; its report reached the main agent.
    expect(events.filter((e) => e.type === "assistant_text").map((e) => (e as { delta: string }).delta).join("")).not.toContain("per seat");

    // The worker's overwrite of an upload asked, naming the worker; the audit log says so too.
    expect(approvals).toEqual([expect.objectContaining({ action: "Change one of your uploaded files", by: "Worker: Clean the data" })]);
    expect((await audit.forSession(s.id)).filter((a) => a.agent === "Worker: Clean the data").map((a) => a.tool)).toEqual(["Write"]);

    // What each kind of agent could use.
    expect(offered.main).toEqual(expect.arrayContaining(["Agent", "mcp__sf__send_file", "mcp__sf__web_search"]));
    expect(offered.researcher).toEqual(expect.arrayContaining(["mcp__sf__web_search", "mcp__sf__web_fetch"]));
    for (const kind of ["researcher", "worker", "reviewer"]) {
      expect(offered[kind], kind).toBeDefined();
      expect(offered[kind]!.filter((t) => ["Agent", "Task", "mcp__sf__send_file", "mcp__sf__browser", "AskUserQuestion"].includes(t)), kind).toEqual([]);
    }
    expect(offered.reviewer!.filter((t) => ["Write", "Edit", "NotebookEdit"].includes(t))).toEqual([]);
    expect(offered.worker).toEqual(expect.arrayContaining(["Write", "Edit"]));
  }, 180_000);
});
