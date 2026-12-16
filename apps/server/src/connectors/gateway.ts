import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ConnectorServerDef, ConnectorToolDef } from "@sf/agent";
import { wrapUntrusted } from "@sf/webtools";
import { ReauthNeededError, type Connections } from "./connections";
import type { ConnectorDef } from "./registry";

/** Tools of one connected app, with names the agent can use and the app's own names behind them. */
export interface ConnectorTools extends ConnectorServerDef {
  name: string;
  /** agent tool name → the app's tool name */
  original: Map<string, string>;
}

/**
 * A tool name the Claude API accepts (letters, digits, _ and -), short enough that
 * `mcp__<server>__<name>` stays within 64 characters. Long names keep a hash so they stay unique.
 */
export function agentToolName(server: string, name: string): string {
  const clean = name.replace(/[^A-Za-z0-9_-]/g, "_");
  const room = 64 - `mcp__${server}__`.length;
  if (clean.length <= room) return clean;
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 6);
  return `${clean.slice(0, room - 7)}_${hash}`;
}

/** Text the agent sees from an MCP tool result: text as is, other content described. */
function resultText(r: { content?: unknown[]; structuredContent?: unknown }): string {
  const parts = (r.content ?? []).map((c) => {
    const item = c as { type: string; text?: string; uri?: string; name?: string; mimeType?: string; resource?: { uri?: string; text?: string } };
    if (item.type === "text") return item.text ?? "";
    if (item.type === "resource_link") return `[link: ${item.name ?? ""} ${item.uri ?? ""}]`;
    if (item.type === "resource") return item.resource?.text ?? `[resource: ${item.resource?.uri ?? ""}]`;
    return `[${item.type}${item.mimeType ? ` ${item.mimeType}` : ""}]`;
  });
  if (!parts.join("").trim() && r.structuredContent !== undefined) return JSON.stringify(r.structuredContent, null, 2);
  return parts.join("\n");
}

const is401 = (err: unknown) => {
  const e = err as { code?: unknown; status?: unknown; message?: unknown; name?: string };
  return e?.code === 401 || e?.status === 401 || e?.name === "UnauthorizedError" || /\b401\b|unauthori[sz]ed/i.test(String(e?.message ?? ""));
};

interface Entry {
  client: Client;
  tools?: ConnectorTools;
  idle?: NodeJS.Timeout;
}

export interface GatewayOptions {
  connections: Connections;
  /** Close a client after this long unused. Default 10 minutes. */
  idleMs?: number;
  /** Most tools listed per app (context cost). Default 60. */
  maxToolsPerApp?: number;
  log?: (m: string) => void;
}

/**
 * The only way the agent reaches the person's apps. Runs on the host: one MCP client per (person, app),
 * the person's token added to each request (refreshed as needed), results wrapped as untrusted. The
 * sandbox gets tool names and schemas, never a token.
 */
export class McpGateway {
  private readonly entries = new Map<string, Promise<Entry>>();

  constructor(private readonly o: GatewayOptions) {}

  /** Tools of every app this person has connected. An app that fails to answer is left out (and logged). */
  async toolsFor(userId: string): Promise<{ tools: ConnectorTools[]; reauth: string[] }> {
    const tools: ConnectorTools[] = [];
    const reauth: string[] = [];
    await Promise.all(
      this.o.connections.connected(userId).map(async (def) => {
        try {
          tools.push(await this.listTools(userId, def));
        } catch (err) {
          if (err instanceof ReauthNeededError) reauth.push(def.id);
          this.o.log?.(`[connectors] ${def.id} tools unavailable for ${userId}: ${err instanceof Error ? err.message : err}`);
        }
      }),
    );
    return { tools: tools.sort((a, b) => a.server.localeCompare(b.server)), reauth };
  }

  /**
   * Calls a tool for the agent. Retries once on a network error; on 401 refreshes the token and retries
   * once; if that fails the connection is marked for reconnecting (ReauthNeededError).
   */
  async call(userId: string, connectorId: string, agentTool: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string }> {
    const def = this.o.connections.def(connectorId);
    if (!def) return { ok: false, content: `There's no app called ${connectorId}.` };
    const entry = await this.entry(userId, def);
    const tools = entry.tools ?? (await this.listTools(userId, def));
    const name = tools.original.get(agentTool);
    if (!name) return { ok: false, content: `${def.name} has no tool called ${agentTool}.` };

    for (let attempt = 0; ; attempt++) {
      try {
        const e = await this.entry(userId, def);
        const r = (await e.client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 })) as { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
        return { ok: !r.isError, content: wrapUntrusted(def.id, resultText(r), new Date()) };
      } catch (err) {
        if (err instanceof ReauthNeededError) throw err;
        this.drop(userId, def.id);
        if (is401(err)) {
          if (attempt > 0) {
            this.o.connections.markNeedsReauth(userId, def.id);
            throw new ReauthNeededError(def.id);
          }
          await this.o.connections.accessToken(userId, def.id, { force: true }); // throws ReauthNeededError if it can't
          continue;
        }
        if (attempt === 0) continue;
        return { ok: false, content: `${def.name} isn't responding (${err instanceof Error ? err.message : String(err)}). Try again later, or tell the person.` };
      }
    }
  }

  /** Forgets the client for an app (after reconnecting or disconnecting), so the next use starts fresh. */
  forget(userId: string, connectorId: string) {
    this.drop(userId, connectorId);
  }

  async close() {
    for (const p of this.entries.values()) void p.then((e) => e.client.close()).catch(() => undefined);
    this.entries.clear();
  }

  private async listTools(userId: string, def: ConnectorDef): Promise<ConnectorTools> {
    const e = await this.entry(userId, def);
    if (e.tools) return e.tools;
    const all: ConnectorToolDef[] = [];
    const original = new Map<string, string>();
    let cursor: string | undefined;
    const max = this.o.maxToolsPerApp ?? 60;
    try {
      do {
        const page = await e.client.listTools(cursor ? { cursor } : undefined, { timeout: 20_000 });
        for (const t of page.tools) {
          if (all.length >= max) break;
          const name = agentToolName(def.id, t.name);
          original.set(name, t.name);
          all.push({
            name,
            description: t.description?.slice(0, 2000),
            inputSchema: t.inputSchema as Record<string, unknown>,
            ...(t.annotations ? { annotations: { readOnlyHint: t.annotations.readOnlyHint, destructiveHint: t.annotations.destructiveHint, title: t.annotations.title } } : {}),
          });
        }
        cursor = page.nextCursor;
      } while (cursor && all.length < max);
    } catch (err) {
      this.drop(userId, def.id);
      if (is401(err)) {
        this.o.connections.markNeedsReauth(userId, def.id);
        throw new ReauthNeededError(def.id);
      }
      throw err;
    }
    e.tools = { server: def.id, name: def.name, tools: all, original };
    return e.tools;
  }

  private entry(userId: string, def: ConnectorDef): Promise<Entry> {
    const key = `${userId}:${def.id}`;
    if (!this.entries.has(key)) {
      const p = this.connect(userId, def).catch((err) => {
        this.entries.delete(key);
        throw err;
      });
      this.entries.set(key, p);
    }
    const p = this.entries.get(key)!;
    void p.then((e) => this.touch(key, e)).catch(() => undefined);
    return p;
  }

  private async connect(userId: string, def: ConnectorDef): Promise<Entry> {
    const connections = this.o.connections;
    // The token is looked up per request, so a refresh takes effect without reconnecting.
    const authFetch: typeof fetch = async (input, init) => {
      const token = await connections.accessToken(userId, def.id);
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token}`);
      return fetch(input, { ...init, headers });
    };
    const transport = new StreamableHTTPClientTransport(new URL(def.url), { fetch: authFetch });
    const client = new Client({ name: "software-factory", version: "0.1.0" });
    try {
      await client.connect(transport, { timeout: 20_000 });
    } catch (err) {
      if (is401(err)) {
        // One refresh, then give up and ask for a reconnect.
        try {
          await connections.accessToken(userId, def.id, { force: true });
          await client.connect(new StreamableHTTPClientTransport(new URL(def.url), { fetch: authFetch }), { timeout: 20_000 });
          return { client };
        } catch (again) {
          if (again instanceof ReauthNeededError) throw again;
          connections.markNeedsReauth(userId, def.id);
          throw new ReauthNeededError(def.id);
        }
      }
      throw err;
    }
    return { client };
  }

  private touch(key: string, e: Entry) {
    if (e.idle) clearTimeout(e.idle);
    e.idle = setTimeout(() => {
      this.entries.delete(key);
      void e.client.close().catch(() => undefined);
    }, this.o.idleMs ?? 10 * 60_000);
    e.idle.unref();
  }

  private drop(userId: string, id: string) {
    const key = `${userId}:${id}`;
    const p = this.entries.get(key);
    this.entries.delete(key);
    void p?.then((e) => {
      if (e.idle) clearTimeout(e.idle);
      return e.client.close();
    }).catch(() => undefined);
  }
}
