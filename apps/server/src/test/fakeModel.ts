import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for the Messages API, for end-to-end tests without a real key or model.
 * `script` decides each reply from the request; replies stream as SSE like the real API.
 */
export type FakeReply =
  | { text: string }
  | { toolUse: { name: string; input: Record<string, unknown> } }
  /** Several tool calls in one reply (the SDK runs them in parallel where it can). */
  | { toolUses: { name: string; input: Record<string, unknown> }[] };

export interface FakeModel {
  url: string;
  requests: { path: string; body: Record<string, unknown> }[];
  close(): Promise<void>;
}

export async function startFakeModel(
  script: (body: Record<string, unknown>, n: number) => FakeReply,
  opts: { delayMs?: number } = {},
): Promise<FakeModel> {
  const requests: FakeModel["requests"] = [];
  let n = 0;
  const server: Server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    requests.push({ path: req.url ?? "", body });
    if (req.url?.startsWith("/v1/messages/count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":100}');
      return;
    }
    if (!req.url?.startsWith("/v1/messages")) {
      res.writeHead(404).end();
      return;
    }
    const k = ++n; // this request's number: ids stay unique when requests overlap
    const reply = script(body, k - 1);
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    const id = `msg_fake_${k}`;
    type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };
    const content: Block[] =
      "text" in reply ? [{ type: "text", text: reply.text }]
      : "toolUse" in reply ? [{ type: "tool_use", id: `toolu_fake_${k}`, name: reply.toolUse.name, input: reply.toolUse.input }]
      : reply.toolUses.map((t, i) => ({ type: "tool_use" as const, id: `toolu_fake_${k}_${i}`, name: t.name, input: t.input }));
    const stopReason = "text" in reply ? "end_turn" : "tool_use";
    const usage = { input_tokens: 50, output_tokens: 10 };
    const message = { id, type: "message", role: "assistant", model: String(body.model ?? "fake"), content, stop_reason: stopReason, stop_sequence: null, usage };

    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(message));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev("message_start", { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 50, output_tokens: 1 } } });
    content.forEach((block, index) => {
      if (block.type === "text") {
        ev("content_block_start", { index, content_block: { type: "text", text: "" } });
        ev("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
      } else {
        ev("content_block_start", { index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
        ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
      }
      ev("content_block_stop", { index });
    });
    ev("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 10 } });
    ev("message_stop", {});
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

/** True if any tool_result block appears in the request's messages. */
export function hasToolResult(body: Record<string, unknown>): boolean {
  return JSON.stringify(body.messages ?? []).includes('"tool_result"');
}
