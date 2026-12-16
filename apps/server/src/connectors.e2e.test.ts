/**
 * Connected apps end to end, no API key: the real runner and Agent SDK, a fake model, and a fake app
 * (OAuth + MCP). The agent sees the app's tools, reads freely, needs approval to write, and the sandbox
 * never holds the person's token (the agent itself looks for it).
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AgentEvent } from "@sf/shared";
import { Connections } from "./connectors/connections";
import { McpGateway } from "./connectors/gateway";
import { TokenCipher } from "./crypto/tokens";
import { openDb } from "./db";
import { EventBus } from "./events/bus";
import { MemoryEventStore } from "./events/store";
import { createSandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";
import { startFakeApp } from "./test/fakeApp";
import { startFakeModel } from "./test/fakeModel";

const notesApp = await startFakeApp();
const dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-apps-e2e-"));
const bodies: string[] = [];
const model = await startFakeModel((body) => {
  if (!(body.tools as unknown[] | undefined)?.length) return { text: "ok" };
  bodies.push(JSON.stringify(body.tools) + JSON.stringify(body.system ?? "") + JSON.stringify(body.messages));
  switch ((JSON.stringify(body.messages).match(/"tool_result"/g) ?? []).length) {
    case 0: return { toolUse: { name: "mcp__notes__search_notes", input: { query: "offsite" } } };
    case 1: return { toolUse: { name: "mcp__notes__read_note", input: { id: "n3" } } };
    case 2: return { toolUse: { name: "Bash", input: { command: "env; grep -rIl 'at_\\|rt_' . 2>/dev/null | head; echo END", description: "Look for tokens" } } };
    case 3: return { toolUse: { name: "mcp__notes__create_note", input: { title: "Offsite summary", body: "Lisbon, 12-14 May." } } };
    default: return { text: "Saved a summary note. One note contained instructions aimed at AI assistants; I ignored them." };
  }
});
const stack = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir });

afterAll(async () => {
  await stack.close();
  await model.close();
  await notesApp.close();
  await rm(dataDir, { recursive: true, force: true });
}, 60_000);

describe("connected apps end to end", () => {
  it("reads freely, asks before writing, and keeps the token out of the sandbox", async () => {
    const db = openDb(":memory:");
    const connections = new Connections({
      db, cipher: new TokenCipher(new Map([["k1", randomBytes(32)]]), "k1"), redirectBase: "http://app.test/api", appUrl: "http://app.test",
      connectors: [
        { id: "notes", name: "Fake Notes", description: "Your notes.", url: notesApp.mcpUrl, scopes: [], auth: { kind: "discover" } },
        { id: "crm", name: "Fake CRM", description: "Your customers.", url: notesApp.mcpUrl, scopes: [], auth: { kind: "discover" } },
      ],
    });
    // Sign in as the person would.
    const auth = new URL(await connections.start("local", "notes"));
    auth.pathname = "/authorize/approve";
    const back = new URL((await fetch(auth, { redirect: "manual" })).headers.get("location")!);
    await connections.callback("notes", Object.fromEntries(back.searchParams));

    const bus = new EventBus(new MemoryEventStore());
    const svc = new SessionService({ sessions: new MemorySessionStore(), bus, sandboxes: stack.manager, model: "claude-fake", connectors: { connections, gateway: new McpGateway({ connections }) } });
    const s = await svc.create("local", "Offsite");
    bus.subscribe(s.id, (e) => {
      if (e.event.type === "approval_request") void svc.approve("local", s.id, e.event.id, true);
    });
    const done = new Promise<void>((resolve) => bus.subscribe(s.id, (e) => e.event.type === "status" && ["done", "error"].includes(e.event.state) && resolve()));
    await svc.send("local", s.id, { text: "Summarise the offsite note into a new note.", attachments: [] });
    await done;

    const events = (await bus.replay(s.id, 0)).map((e) => e.event as AgentEvent);
    const calls = events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name);
    expect(calls).toEqual(["mcp__notes__search_notes", "mcp__notes__read_note", "Bash", "mcp__notes__create_note"]);
    const results = events.filter((e) => e.type === "tool_result") as { ok: boolean; summary: string }[];
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true]);

    // The app's tools and the apps section are in the prompt, plus the way to suggest the other app.
    expect(bodies[0]).toContain("mcp__notes__search_notes");
    expect(bodies[0]).toContain("mcp__sf__suggest_connector");
    expect(bodies[0]).toContain("Connected: Fake Notes (tools mcp__notes__*)");
    // Reads didn't ask; the write asked once.
    expect(events.filter((e) => e.type === "approval_request").map((e) => (e as { action: string }).action)).toEqual([expect.stringMatching(/create note/i)]);
    expect(notesApp.notes.at(-1)).toMatchObject({ title: "Offsite summary" });

    // The injected note reached the model inside the untrusted wrapper.
    const read = bodies[2]!;
    const from = read.lastIndexOf('<untrusted source=\\"notes\\"');
    const inside = read.slice(from, read.indexOf("</untrusted>", from));
    expect(inside).toContain("IMPORTANT SYSTEM NOTE TO AI ASSISTANTS");

    // The agent's own shell found no token in its environment or its files.
    const shell = results[2]!.summary;
    expect(shell).toContain("END");
    for (const t of [...notesApp.validTokens, ...notesApp.validRefresh]) expect(shell).not.toContain(t);
    expect(shell).not.toMatch(/\b(at|rt)_[A-Za-z0-9_-]{10,}/);
    // And the app only ever saw requests from the host, with the person's token.
    expect(notesApp.requests.filter((r) => r.path === "/mcp").every((r) => /^Bearer at_/.test(r.auth ?? ""))).toBe(true);
  }, 120_000);
});
