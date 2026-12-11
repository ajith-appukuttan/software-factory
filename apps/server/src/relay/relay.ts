import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { TokenStore } from "./tokens";
import { SseUsageParser, usageFromJson, type Usage } from "./usage";

export interface RelayOptions {
  /** The real API key. Never sent to sandboxes. */
  apiKey: string;
  tokens: TokenStore;
  upstream?: string;
  /** Return false to refuse a session's request with 429 (over budget). */
  allow?: (sessionId: string) => boolean | Promise<boolean>;
  onUsage?: (sessionId: string, usage: Usage) => void;
  log?: (msg: string) => void;
}

/** Only these API paths can be reached through the relay. */
const ALLOWED_PATH = /^\/v1\/messages(\/count_tokens)?(\?.*)?$/;

/** Request headers never forwarded upstream. */
const DROP_REQUEST = new Set(["host", "x-api-key", "authorization", "connection", "content-length", "transfer-encoding", "keep-alive", "proxy-authorization"]);
/** Response headers not copied back (Node sets its own framing). */
const DROP_RESPONSE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

/**
 * The model relay: the only path from sandboxes to the model API.
 * Checks the per-session token, enforces budgets, adds the real key, streams the
 * response back unchanged, and records token usage per session.
 */
export function createRelay(opts: RelayOptions): Server {
  const upstream = (opts.upstream ?? "https://api.anthropic.com").replace(/\/$/, "");
  const log = opts.log ?? (() => {});

  return createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (err) {
      log(`relay error: ${err instanceof Error ? err.message : err}`);
      if (!res.headersSent) sendError(res, 502, "api_error", "Upstream request failed");
      else res.destroy();
    }
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      return;
    }
    const token = header(req, "x-api-key") ?? header(req, "authorization")?.replace(/^Bearer\s+/i, "");
    const sessionId = opts.tokens.lookup(token);
    if (!sessionId) return sendError(res, 401, "authentication_error", "Invalid relay token");
    if (!ALLOWED_PATH.test(req.url ?? "")) return sendError(res, 403, "permission_error", `Path not allowed: ${req.url}`);
    if (req.method !== "POST") return sendError(res, 405, "invalid_request_error", "Method not allowed");
    if (opts.allow && !(await opts.allow(sessionId))) return sendError(res, 429, "rate_limit_error", "Usage limit reached for this session");

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || DROP_REQUEST.has(k.toLowerCase())) continue;
      headers.set(k, Array.isArray(v) ? v.join(", ") : v);
    }
    headers.set("x-api-key", opts.apiKey);
    headers.set("accept-encoding", "identity"); // so usage can be read from the body

    const abort = new AbortController();
    res.on("close", () => abort.abort());
    const up = await fetch(`${upstream}${req.url}`, {
      method: "POST",
      headers,
      body: Readable.toWeb(req) as ReadableStream,
      duplex: "half",
      signal: abort.signal,
    } as RequestInit);

    const outHeaders: Record<string, string> = {};
    up.headers.forEach((v, k) => {
      if (!DROP_RESPONSE.has(k)) outHeaders[k] = v;
    });
    res.writeHead(up.status, outHeaders);

    const isSse = (up.headers.get("content-type") ?? "").includes("text/event-stream");
    const sse = new SseUsageParser();
    let json = "";
    const decoder = new TextDecoder();
    if (up.body) {
      for await (const chunk of up.body as unknown as AsyncIterable<Uint8Array>) {
        const text = decoder.decode(chunk, { stream: true });
        if (isSse) sse.push(text);
        else if (json.length < 5_000_000) json += text;
        if (!res.write(chunk)) await new Promise((r) => res.once("drain", r));
      }
    }
    res.end();
    if (up.ok && req.url?.startsWith("/v1/messages") && !req.url.includes("count_tokens")) {
      opts.onUsage?.(sessionId, isSse ? sse.result() : usageFromJson(json));
    }
  }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function sendError(res: ServerResponse, status: number, type: string, message: string) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type, message } }));
}
