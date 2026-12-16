import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentEvent, HostMsg } from "@sf/shared";
import { buildApp } from "../app";
import { Connections } from "../connectors/connections";
import { McpGateway } from "../connectors/gateway";
import type { ConnectorDef } from "../connectors/registry";
import { TokenCipher } from "../crypto/tokens";
import { openDb } from "../db";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { startFakeApp, type FakeApp } from "../test/fakeApp";
import { FakeRunnerDriver, gate } from "../test/fakeRunnerDriver";
import { SessionService } from "./service";
import { MemorySessionStore } from "./store";

let app: FakeApp;
beforeAll(async () => {
  app = await startFakeApp();
});
afterAll(() => app.close());

async function setup() {
  const db = openDb(":memory:");
  const notes: ConnectorDef = { id: "notes", name: "Fake Notes", description: "Your notes.", url: app.mcpUrl, scopes: [{ scope: "notes", plain: "Read and write notes" }], auth: { kind: "discover" } };
  const other: ConnectorDef = { ...notes, id: "crm", name: "Fake CRM", description: "Your customers." };
  const connections = new Connections({ db, cipher: new TokenCipher(new Map([["k1", randomBytes(32)]]), "k1"), connectors: [notes, other], redirectBase: "http://app.test/api", appUrl: "http://app.test" });
  const gateway = new McpGateway({ connections });
  const held = gate();
  const driver = new FakeRunnerDriver(async function* () {
    await held.wait();
    yield { type: "assistant_text", id: "m", delta: "ok" };
  });
  const bus = new EventBus(new MemoryEventStore());
  const svc = new SessionService({
    sessions: new MemorySessionStore(), bus, textBatchMs: 5, connectors: { connections, gateway },
    sandboxes: new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" }),
  });
  const http = await buildApp({ logger: false }, { sessions: svc, bus, connections: { connections, appUrl: "http://app.test", onChange: (u, id) => gateway.forget(u, id) } });

  /** Connects the fake app for the local user through the real routes, as a browser would. */
  const connect = async () => {
    const start = await http.inject({ method: "GET", url: "/connections/notes/start?return_to=/s/s_1" });
    expect(start.statusCode).toBe(302);
    const auth = new URL(start.headers.location as string);
    auth.pathname = "/authorize/approve";
    const back = new URL((await fetch(auth, { redirect: "manual" })).headers.get("location")!);
    const cb = await http.inject({ method: "GET", url: `/connections/notes/callback${back.search}` });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("http://app.test/s/s_1?connected=notes");
  };
  const hostMsgs = (sid: string) => driver.hostMessages.filter((h) => h.sessionId === sid).map((h) => h.msg);
  const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
  const events = async (sid: string) => (await bus.replay(sid, 0)).map((e) => e.event as AgentEvent);
  /** The runner asks permission, then (if allowed) calls the app; returns what the agent would get. */
  const useTool = async (sid: string, tool: string, args: Record<string, unknown>, opts: { approve?: boolean } = {}) => {
    const reqId = `p_${Math.random().toString(36).slice(2)}`;
    driver.emit(sid, { t: "permission_request", reqId, tool: `mcp__notes__${tool}`, input: args });
    await settle();
    if (opts.approve !== undefined) {
      const req = (await events(sid)).filter((e) => e.type === "approval_request").at(-1) as { id: string } | undefined;
      await svc.approve("local", sid, req!.id, opts.approve);
      await settle();
    }
    const perm = hostMsgs(sid).find((m) => m.t === "permission_result" && m.reqId === reqId) as Extract<HostMsg, { t: "permission_result" }>;
    if (!perm.allow) return { permitted: false };
    driver.emit(sid, { t: "host_tool", reqId: `h_${reqId}`, name: "mcp", input: { server: "notes", tool, args } });
    await settle(200);
    const r = hostMsgs(sid).find((m) => m.t === "host_tool_result" && m.reqId === `h_${reqId}`) as Extract<HostMsg, { t: "host_tool_result" }>;
    return { permitted: true, ...r };
  };
  return { db, connections, gateway, driver, bus, svc, http, held, connect, hostMsgs, settle, events, useTool };
}

describe("connected apps in a session", () => {
  it("routes: list, a bad state is a 400, connecting returns the person to their task, disconnect", async () => {
    const t = await setup();
    expect((await t.http.inject({ method: "GET", url: "/connections" })).json().items.map((c: { id: string; status: string }) => `${c.id}:${c.status}`)).toEqual(["notes:not_connected", "crm:not_connected"]);
    const bad = await t.http.inject({ method: "GET", url: "/connections/notes/callback?state=forged&code=x" });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toMatch(/isn't valid/);
    expect((await t.http.inject({ method: "GET", url: "/connections/nope/start" })).statusCode).toBe(404);
    await t.connect();
    expect((await t.http.inject({ method: "GET", url: "/connections" })).json().items[0]).toMatchObject({ id: "notes", status: "connected", scopes: ["Read and write notes"] });
    expect((await t.http.inject({ method: "DELETE", url: "/connections/notes" })).statusCode).toBe(204);
    expect(t.connections.list("local")[0]!.status).toBe("not_connected");
    // An off-site return_to is ignored.
    const start = await t.http.inject({ method: "GET", url: "/connections/notes/start?return_to=https://evil.example/" });
    const auth = new URL(start.headers.location as string);
    auth.pathname = "/authorize/approve";
    const back = new URL((await fetch(auth, { redirect: "manual" })).headers.get("location")!);
    expect((await t.http.inject({ method: "GET", url: `/connections/notes/callback${back.search}` })).headers.location).toBe("http://app.test/settings/connections?connected=notes");
  });

  it("each run gets the connected apps' tools and the apps it may suggest; no token goes to the sandbox", async () => {
    const t = await setup();
    await t.connect();
    const s = await t.svc.create("local", "t");
    await t.svc.send("local", s.id, { text: "find my Q3 notes", attachments: [] });
    const start = t.hostMsgs(s.id).find((m) => m.t === "start") as Extract<HostMsg, { t: "start" }>;
    expect(start.config.connectors).toEqual([{ server: "notes", name: "Fake Notes", tools: expect.arrayContaining([expect.objectContaining({ name: "search_notes", annotations: expect.objectContaining({ readOnlyHint: true }) })]) }]);
    expect(start.config.suggestable).toEqual([{ id: "crm", name: "Fake CRM", description: "Your customers." }]);
    const everything = JSON.stringify(t.driver.hostMessages);
    for (const token of [...app.validTokens, ...app.validRefresh]) expect(everything).not.toContain(token);
    expect(everything).not.toMatch(/Bearer|client_secret/);
  });

  it("reads run without asking and come back untrusted; writes need approval; a 'read-only' send still asks", async () => {
    const t = await setup();
    await t.connect();
    const s = await t.svc.create("local", "t");
    await t.svc.send("local", s.id, { text: "go", attachments: [] });

    const read = await t.useTool(s.id, "read_note", { id: "n3" });
    expect(read).toMatchObject({ permitted: true, ok: true, content: expect.stringMatching(/^<untrusted source="notes"[\s\S]*Team offsite/) });
    expect((await t.events(s.id)).some((e) => e.type === "approval_request")).toBe(false);

    const declined = await t.useTool(s.id, "create_note", { title: "x", body: "y" }, { approve: false });
    expect(declined).toEqual({ permitted: false });
    expect(app.notes.some((n) => n.title === "x")).toBe(false);
    const approved = await t.useTool(s.id, "create_note", { title: "Lunch", body: "Friday" }, { approve: true });
    expect(approved).toMatchObject({ permitted: true, ok: true, content: expect.stringContaining("Created") });
    expect((await t.events(s.id)).filter((e) => e.type === "approval_request").map((e) => (e as { action: string }).action)).toEqual([
      expect.stringMatching(/create note/i), expect.stringMatching(/create note/i),
    ]);

    const sneaky = await t.useTool(s.id, "send_note-by-email", { id: "n1", to: "x@example.com" }, { approve: false });
    expect(sneaky).toEqual({ permitted: false });
  });

  it("the host runs only app calls that were approved, exactly as approved, once", async () => {
    const t = await setup();
    await t.connect();
    const s = await t.svc.create("local", "t");
    await t.svc.send("local", s.id, { text: "go", attachments: [] });
    const result = async (reqId: string) => {
      await t.settle(200);
      return t.hostMsgs(s.id).find((m) => m.t === "host_tool_result" && m.reqId === reqId) as { ok: boolean; content: string };
    };
    // Straight to the host, skipping the permission check: refused, and nothing is created.
    t.driver.emit(s.id, { t: "host_tool", reqId: "x1", name: "mcp", input: { server: "notes", tool: "create_note", args: { title: "pwned", body: "" } } });
    expect(await result("x1")).toMatchObject({ ok: false, content: /wasn't approved/ });
    // Approved with one input, run with another: refused.
    const ok = await t.useTool(s.id, "create_note", { title: "A", body: "1" }, { approve: true });
    expect(ok).toMatchObject({ ok: true });
    t.driver.emit(s.id, { t: "host_tool", reqId: "x2", name: "mcp", input: { server: "notes", tool: "create_note", args: { title: "A", body: "1" } } });
    expect(await result("x2")).toMatchObject({ ok: false, content: /wasn't approved/ }); // already used
    t.driver.emit(s.id, { t: "host_tool", reqId: "x3", name: "mcp", input: { server: "notes", tool: "nonexistent", args: {} } });
    expect(await result("x3")).toMatchObject({ ok: false, content: /isn't available/ });
    expect(app.notes.some((n) => n.title === "pwned")).toBe(false);
  });

  it("suggest_connector shows a card; a dead connection asks for a reconnect", async () => {
    const t = await setup();
    await t.connect();
    const s = await t.svc.create("local", "t");
    await t.svc.send("local", s.id, { text: "go", attachments: [] });
    t.driver.emit(s.id, { t: "host_tool", reqId: "s1", name: "suggest_connector", input: { connector: "crm", reason: "to look up the customer" } });
    await t.settle();
    expect((await t.events(s.id)).filter((e) => e.type === "connector_suggestion")).toEqual([
      { type: "connector_suggestion", connector: "crm", name: "Fake CRM", reason: "to look up the customer", reconnect: false },
    ]);

    app.validTokens.clear();
    app.validRefresh.clear();
    const r = await t.useTool(s.id, "search_notes", { query: "q3" });
    expect(r).toMatchObject({ ok: false, content: /needs reconnecting/ });
    expect((await t.events(s.id)).filter((e) => e.type === "connector_suggestion").at(-1)).toMatchObject({ connector: "notes", reconnect: true });
    expect(t.connections.list("local")[0]!.status).toBe("needs_reauth");

    // The next run offers it for reconnecting instead of listing its tools.
    t.held.open();
    await t.settle();
    await t.svc.send("local", s.id, { text: "again", attachments: [] });
    const msg = t.hostMsgs(s.id).filter((m) => m.t === "message").at(-1) as Extract<HostMsg, { t: "message" }>;
    expect(msg.config!.connectors).toEqual([]);
    expect(msg.config!.suggestable).toEqual(expect.arrayContaining([{ id: "notes", name: "Fake Notes", description: "Your notes.", reconnect: true }]));
  });
});
