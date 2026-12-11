import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRelay, RelayTokens, SseUsageParser, type Usage } from "./index";

const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));

/** A fake model API that records what it received. */
let seen: { url?: string; headers: IncomingMessage["headers"]; body: string }[] = [];
let releaseStream: () => void = () => {};
const fakeApi = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  seen.push({ url: req.url, headers: req.headers, body });
  if (JSON.parse(body || "{}").stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120,"cache_read_input_tokens":30,"output_tokens":1}}}\n\n`);
    await new Promise<void>((r) => (releaseStream = r));
    res.write(`event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":42}}\n\n`);
    res.end(`event: message_stop\ndata: {"type":"message_stop"}\n\n`);
  } else {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_1", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 10, output_tokens: 5 } }));
  }
});

const tokens = new RelayTokens();
const usage: { sessionId: string; usage: Usage }[] = [];
const overBudget = new Set<string>();
let relayUrl = "";
let relay: Server;

beforeAll(async () => {
  const upstream = await listen(fakeApi);
  relay = createRelay({
    apiKey: "sk-real-key",
    tokens,
    upstream,
    allow: (id) => !overBudget.has(id),
    onUsage: (sessionId, u) => usage.push({ sessionId, usage: u }),
  });
  relayUrl = await listen(relay);
});
afterAll(async () => {
  await close(relay);
  await close(fakeApi);
});

const post = (token: string | undefined, body: object, path = "/v1/messages") =>
  fetch(`${relayUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", ...(token ? { "x-api-key": token } : {}) },
    body: JSON.stringify(body),
  });

describe("relay", () => {
  it("swaps the relay token for the real key and records usage", async () => {
    seen = [];
    const t = tokens.issue("s1");
    const res = await post(t, { model: "m", messages: [] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { content: { text: string }[] }).content[0]!.text).toBe("hi");
    expect(seen[0]!.headers["x-api-key"]).toBe("sk-real-key");
    expect(JSON.stringify(seen[0]!.headers)).not.toContain(t);
    expect(seen[0]!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(usage.at(-1)).toEqual({ sessionId: "s1", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } });
  });

  it("accepts a Bearer token too", async () => {
    const t = tokens.issue("s-bearer");
    const res = await fetch(`${relayUrl}/v1/messages`, { method: "POST", headers: { authorization: `Bearer ${t}` }, body: "{}" });
    expect(res.status).toBe(200);
  });

  it("streams server-sent events through as they arrive", async () => {
    const t = tokens.issue("s2");
    const res = await post(t, { stream: true });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("message_start"); // arrived while upstream is still holding the stream open
    releaseStream();
    let rest = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
    expect(rest).toContain("message_stop");
    await new Promise((r) => setTimeout(r, 20));
    expect(usage.at(-1)).toEqual({ sessionId: "s2", usage: { inputTokens: 120, outputTokens: 42, cacheReadTokens: 30, cacheWriteTokens: 0 } });
  });

  it("rejects missing, unknown and revoked tokens", async () => {
    expect((await post(undefined, {})).status).toBe(401);
    expect((await post("sfr_bogus", {})).status).toBe(401);
    const t = tokens.issue("s3");
    tokens.revoke("s3");
    expect((await post(t, {})).status).toBe(401);
  });

  it("only allows the Messages API", async () => {
    const t = tokens.issue("s4");
    expect((await post(t, {}, "/v1/files")).status).toBe(403);
    expect((await post(t, {}, "/api/oauth/token")).status).toBe(403);
    expect((await post(t, {}, "/v1/messages/count_tokens")).status).toBe(200);
  });

  it("refuses sessions over budget with 429", async () => {
    const t = tokens.issue("s5");
    overBudget.add("s5");
    const res = await post(t, {});
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { type: string } }).error.type).toBe("rate_limit_error");
  });

  it("re-issuing a token invalidates the old one", () => {
    const a = tokens.issue("s6");
    const b = tokens.issue("s6");
    expect(tokens.lookup(a)).toBeUndefined();
    expect(tokens.lookup(b)).toBe("s6");
  });
});

describe("SseUsageParser", () => {
  it("handles events split across chunks", () => {
    const p = new SseUsageParser();
    const s = `data: {"type":"message_start","message":{"usage":{"input_tokens":7}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n\n`;
    for (const part of [s.slice(0, 15), s.slice(15, 60), s.slice(60)]) p.push(part);
    expect(p.result()).toMatchObject({ inputTokens: 7, outputTokens: 3 });
  });
});
