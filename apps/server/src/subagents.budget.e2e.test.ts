/** A subagent that never stops is stopped at its token budget; the main agent carries on (real runner and SDK). */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import type { AgentEvent } from "@sf/shared";
import { WebFetcher, WebTools } from "@sf/webtools";
import { EventBus } from "./events/bus";
import { MemoryEventStore } from "./events/store";
import { createSandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";
import { startFakeModel } from "./test/fakeModel";

const fetcher = new WebFetcher();
const dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-sub-budget-"));
let researcherRequests = 0;
const model = await startFakeModel((body) => {
  if (!(body.tools as unknown[] | undefined)?.length) return { text: "ok" };
  const system = JSON.stringify(body.system ?? "");
  const results = (JSON.stringify(body.messages).match(/"tool_result"/g) ?? []).length;
  if (system.includes("You research one question")) {
    researcherRequests++;
    return { toolUse: { name: "mcp__sf__web_search", input: { query: `more ${results}` } } }; // never finishes
  }
  if (results === 0) return { toolUse: { name: "Agent", input: { subagent_type: "researcher", description: "Endless", prompt: "Research forever." } } };
  return { text: "The researcher ran out of budget; here is what I have." };
});
const stack = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir });
afterAll(async () => {
  await stack.close();
  await model.close();
  await fetcher.close();
  await rm(dataDir, { recursive: true, force: true });
}, 60_000);

it("stops a subagent at its token budget and the run finishes", async () => {
  const bus = new EventBus(new MemoryEventStore());
  const svc = new SessionService({
    sessions: new MemorySessionStore(), bus, sandboxes: stack.manager, model: "claude-fake",
    hostTools: new WebTools({ fetcher, search: { name: "fake", search: async (q) => [{ title: q, url: "https://example.com/", snippet: q }] } }),
    subagents: { enabled: true, tokenBudget: 400 },
  });
  const s = await svc.create("local", "Budget");
  const done = new Promise<void>((resolve) => bus.subscribe(s.id, (e) => e.event.type === "status" && ["done", "error"].includes(e.event.state) && resolve()));
  await svc.send("local", s.id, { text: "Research it.", attachments: [] });
  await done;
  const events = (await bus.replay(s.id, 0)).map((e) => e.event as AgentEvent);
  const call = events.find((e) => e.type === "tool_call" && e.name === "Agent")!;
  expect(events.find((e) => e.type === "subagent_done")).toMatchObject({ id: (call as { id: string }).id, status: "stopped", reason: "It went over its budget of 400 tokens." });
  expect(events.at(-1)).toMatchObject({ type: "status", state: "done" });
  expect(events.some((e) => e.type === "assistant_text" && e.delta.includes("ran out of budget"))).toBe(true);
  expect(researcherRequests).toBeLessThan(20);
}, 120_000);
