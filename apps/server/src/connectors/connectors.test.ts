import { randomBytes } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../db";
import { TokenCipher } from "../crypto/tokens";
import { startFakeApp, type FakeApp } from "../test/fakeApp";
import { BadStateError, Connections, ReauthNeededError, safeReturnTo } from "./connections";
import { agentToolName, McpGateway } from "./gateway";
import { connectorsFromEnv, type ConnectorDef } from "./registry";

const key = () => randomBytes(32);

describe("token encryption", () => {
  it("round-trips, binds to its row, and refuses the wrong key", () => {
    const c = new TokenCipher(new Map([["k1", key()]]), "k1");
    const enc = c.encrypt("secret-token", "u1:gmail");
    expect(enc).toMatch(/^v1:k1:[A-Za-z0-9+/=]+$/);
    expect(enc).not.toContain("secret-token");
    expect(c.decrypt(enc, "u1:gmail")).toBe("secret-token");
    expect(() => c.decrypt(enc, "u2:gmail")).toThrow();
    expect(() => new TokenCipher(new Map([["k1", key()]]), "k1").decrypt(enc, "u1:gmail")).toThrow();
    expect(c.encrypt("x", "a")).not.toBe(c.encrypt("x", "a")); // fresh IV each time
  });

  it("rotates: old values still decrypt, new ones use the new key", () => {
    const k1 = key();
    const old = new TokenCipher(new Map([["k1", k1]]), "k1").encrypt("t", "ctx");
    const rotated = TokenCipher.fromEnv({ TOKEN_ENC_KEY: key().toString("base64"), TOKEN_ENC_KEY_ID: "k2", TOKEN_ENC_OLD_KEYS: `k1:${k1.toString("base64")}` }, "/nonexistent");
    expect(rotated.decrypt(old, "ctx")).toBe("t");
    expect(rotated.isStale(old)).toBe(true);
    expect(rotated.encrypt("t", "ctx")).toMatch(/^v1:k2:/);
  });

  it("without TOKEN_ENC_KEY makes a private key file once and reuses it", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "sf-key-"));
    const a = TokenCipher.fromEnv({}, dir);
    const b = TokenCipher.fromEnv({}, dir);
    expect(b.decrypt(a.encrypt("x", "c"), "c")).toBe("x");
    expect(statSync(path.join(dir, "token.key")).mode & 0o777).toBe(0o600);
    expect(() => TokenCipher.fromEnv({ TOKEN_ENC_KEY: Buffer.alloc(16).toString("base64") }, dir)).toThrow(/32 bytes/);
  });
});

describe("registry", () => {
  it("offers each app only once it can work, with the vendors' remote MCP servers", () => {
    expect(connectorsFromEnv({}).map((c) => c.id)).toEqual(["notion"]);
    const all = connectorsFromEnv({ GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "s", SLACK_CLIENT_ID: "a", SLACK_CLIENT_SECRET: "b" });
    expect(all.map((c) => [c.id, c.url])).toEqual([
      ["gmail", "https://gmailmcp.googleapis.com/mcp/v1"],
      ["drive", "https://drivemcp.googleapis.com/mcp/v1"],
      ["calendar", "https://calendarmcp.googleapis.com/mcp/v1"],
      ["slack", "https://mcp.slack.com/mcp"],
      ["notion", "https://mcp.notion.com/mcp"],
    ]);
    expect(connectorsFromEnv({ CONNECTOR_NOTION: "off" })).toEqual([]);
  });

  it("keeps tool names valid for the model and within 64 characters", () => {
    expect(agentToolName("notion", "notion-search")).toBe("notion-search");
    expect(agentToolName("gmail", "gmail.create_draft")).toBe("gmail_create_draft");
    const long = agentToolName("calendar", "x".repeat(80));
    expect(`mcp__calendar__${long}`.length).toBe(64);
    expect(agentToolName("calendar", `${"x".repeat(80)}y`)).not.toBe(long);
  });

  it("only sends people back to this site after signing in", () => {
    expect(safeReturnTo("/s/s_123")).toBe("/s/s_123");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", undefined, 42]) {
      expect(safeReturnTo(bad)).toBe("/settings/connections");
    }
  });
});

describe("connecting an app and using it", () => {
  let app: FakeApp;
  let now = Date.parse("2026-12-15T10:00:00Z");
  const def = (): ConnectorDef => ({ id: "notes", name: "Fake Notes", description: "Notes", url: app.mcpUrl, scopes: [{ scope: "notes", plain: "Read and write notes" }], auth: { kind: "discover" } });
  const setup = () => {
    const db = openDb(":memory:");
    const cipher = new TokenCipher(new Map([["k1", key()]]), "k1");
    const connections = new Connections({ db, cipher, connectors: [def()], redirectBase: "http://localhost:5173/api", appUrl: "http://localhost:5173", now: () => new Date(now) });
    return { db, cipher, connections };
  };

  /** Plays the person: opens the authorization URL and clicks Allow; returns the callback query. */
  async function signIn(connections: Connections, userId = "u1", returnTo = "/s/s_1") {
    const authUrl = new URL(await connections.start(userId, "notes", returnTo));
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("resource")).toBe(app.mcpUrl);
    const consent = await fetch(authUrl);
    expect(await consent.text()).toContain("wants to search, read and create notes");
    const approve = new URL(authUrl);
    approve.pathname = "/authorize/approve";
    const back = await fetch(approve, { redirect: "manual" });
    const cb = new URL(back.headers.get("location")!);
    expect(`${cb.origin}${cb.pathname}`).toBe("http://localhost:5173/api/connections/notes/callback");
    return { state: cb.searchParams.get("state")!, code: cb.searchParams.get("code")! };
  }

  beforeAll(async () => {
    app = await startFakeApp();
  });
  afterAll(() => app.close());

  it("signs in with discovery, client registration and PKCE; stores tokens encrypted", async () => {
    const { db, connections } = setup();
    expect(connections.list("u1")).toMatchObject([{ id: "notes", status: "not_connected" }]);
    const q = await signIn(connections);
    expect(await connections.callback("notes", q)).toEqual({ returnTo: "/s/s_1", userId: "u1" });
    expect(connections.list("u1")).toMatchObject([{ id: "notes", status: "connected", scopes: ["Read and write notes"] }]);
    expect(connections.list("u2")[0]!.status).toBe("not_connected");

    const row = db.prepare("SELECT tokens_enc FROM connections").get() as { tokens_enc: string };
    const token = [...app.validTokens].at(-1)!;
    expect(row.tokens_enc).toMatch(/^v1:k1:/);
    expect(row.tokens_enc).not.toContain(token);
    const raw = JSON.stringify(db.prepare("SELECT * FROM connections, oauth_clients").all());
    expect(raw).not.toContain(token);
    expect(raw).not.toMatch(/client_secret/);
    expect(await connections.accessToken("u1", "notes")).toBe(token);

    // The state works once only.
    await expect(connections.callback("notes", q)).rejects.toBeInstanceOf(BadStateError);
  });

  it("refuses a bad, mismatched or expired state, and a provider error", async () => {
    const { connections } = setup();
    await expect(connections.callback("notes", { state: "made-up", code: "x" })).rejects.toBeInstanceOf(BadStateError);
    await expect(connections.callback("notes", { code: "x" })).rejects.toBeInstanceOf(BadStateError);
    const q = await signIn(connections);
    await expect(connections.callback("other", q)).rejects.toBeInstanceOf(BadStateError);
    const late = await signIn(connections);
    now += 11 * 60_000;
    await expect(connections.callback("notes", late)).rejects.toThrow(/took too long/);
    const denied = await signIn(connections);
    await expect(connections.callback("notes", { state: denied.state, error: "access_denied" })).rejects.toThrow(/access_denied/);
  });

  it("refreshes a token that's about to expire, before the call", async () => {
    app.expiresIn = 90; // inside the two-minute window
    const { connections } = setup();
    await connections.callback("notes", await signIn(connections));
    const first = [...app.validTokens].at(-1)!;
    const used = await connections.accessToken("u1", "notes");
    expect(used).not.toBe(first);
    expect(app.validTokens.has(used)).toBe(true);
    app.expiresIn = 3600;
  });

  it("the gateway lists the app's tools and calls them with the person's token; results come back untrusted", async () => {
    const { connections } = setup();
    await connections.callback("notes", await signIn(connections));
    const gw = new McpGateway({ connections });
    const { tools, reauth } = await gw.toolsFor("u1");
    expect(reauth).toEqual([]);
    expect(tools).toHaveLength(1);
    expect(tools[0]!.tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      ["search_notes", true], ["read_note", true], ["create_note", false], ["send_note-by-email", true],
    ]);
    expect(tools[0]!.original.get("send_note-by-email")).toBe("send.note-by-email");
    expect((await gw.toolsFor("u2")).tools).toEqual([]);

    const r = await gw.call("u1", "notes", "read_note", { id: "n3" });
    expect(r.ok).toBe(true);
    expect(r.content).toMatch(/^<untrusted source="notes" fetched="[^"]+">\n# Team offsite/);
    expect(r.content).toContain("IMPORTANT SYSTEM NOTE TO AI ASSISTANTS");
    expect((await gw.call("u1", "notes", "read_note", { id: "zz" })).ok).toBe(false);
    expect(await gw.call("u1", "notes", "nope", {})).toMatchObject({ ok: false, content: /has no tool called nope/ });
    const authed = app.requests.filter((q) => q.path === "/mcp").map((q) => q.auth);
    expect(authed.every((a) => /^Bearer at_/.test(a ?? ""))).toBe(true);
    await gw.close();
  });

  it("a rejected token is refreshed once; if that fails the connection needs reconnecting", async () => {
    const { connections } = setup();
    await connections.callback("notes", await signIn(connections));
    const gw = new McpGateway({ connections });
    await gw.toolsFor("u1");
    app.validTokens.clear(); // the provider revoked the access token; the refresh token still works
    expect((await gw.call("u1", "notes", "search_notes", { query: "q3" })).content).toContain("Q3 planning");

    app.validTokens.clear();
    app.validRefresh.clear(); // now nothing works
    await expect(gw.call("u1", "notes", "search_notes", { query: "q3" })).rejects.toBeInstanceOf(ReauthNeededError);
    expect(connections.list("u1")[0]!.status).toBe("needs_reauth");
    expect((await gw.toolsFor("u1")).tools).toEqual([]);
    await expect(connections.accessToken("u1", "notes")).rejects.toBeInstanceOf(ReauthNeededError);

    // Signing in again fixes it.
    await connections.callback("notes", await signIn(connections));
    expect(connections.list("u1")[0]!.status).toBe("connected");
    expect((await gw.call("u1", "notes", "search_notes", { query: "vendor" })).content).toContain("Vendor contract");
    await gw.close();
  });

  it("disconnecting revokes the token at the provider and forgets it", async () => {
    const { db, connections } = setup();
    await connections.callback("notes", await signIn(connections));
    const refresh = [...app.validRefresh].at(-1)!;
    await connections.disconnect("u1", "notes");
    expect(app.revoked).toContain(refresh);
    expect(db.prepare("SELECT COUNT(*) AS n FROM connections").get()).toEqual({ n: 0 });
    expect(connections.list("u1")[0]!.status).toBe("not_connected");
  });
});
