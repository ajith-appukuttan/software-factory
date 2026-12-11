/**
 * End to end, no API key: the real runner and the real Agent SDK, talking through the
 * relay to a fake model API. Covers the runner protocol, permission round-trips,
 * follow-up turns that resume the conversation, and relay usage accounting.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerMsg } from "@sf/shared";
import { createRelay, RelayTokens, type Usage } from "../relay";
import { hasToolResult, startFakeModel, type FakeModel } from "../test/fakeModel";
import { ProcessDriver } from "./processDriver";
import { SandboxManager } from "./manager";
import type { Sandbox } from "./types";

let root: string;
let model: FakeModel;
let relay: Server;
let manager: SandboxManager;
let driver: ProcessDriver;
const usage: Usage[] = [];
let decision: "allow" | "deny" = "allow";

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "sf-e2e-"));
  driver = new ProcessDriver(root);
  model = await startFakeModel((body) => {
    const last = JSON.stringify((body.messages as unknown[]).at(-1));
    if (last.includes("second task")) return { text: "Second turn done." };
    if (hasToolResult(body)) return { text: last.includes("declined") ? "Okay, I won't write it." : "Done. I wrote outputs/hello.txt." };
    return { toolUse: { name: "Write", input: { file_path: `${driver.workspaceOf("s1")}/outputs/hello.txt`, content: "hi\n" } } };
  });
  const tokens = new RelayTokens();
  relay = createRelay({ apiKey: "sk-test", tokens, upstream: model.url, onUsage: (_s, u) => usage.push(u) });
  await new Promise<void>((r) => relay.listen(0, "127.0.0.1", () => r()));
  manager = new SandboxManager({ driver, tokens, relayUrl: `http://127.0.0.1:${(relay.address() as AddressInfo).port}` });
}, 30_000);

afterAll(async () => {
  await manager?.shutdown();
  await new Promise((r) => relay?.close(r));
  await model?.close();
  await rm(root, { recursive: true, force: true });
});

async function runTurn(sb: Sandbox, start: () => void): Promise<RunnerMsg[]> {
  start();
  const msgs: RunnerMsg[] = [];
  for await (const m of sb.conn.messages()) {
    msgs.push(m);
    if (m.t === "permission_request") sb.conn.send({ t: "permission_result", reqId: m.reqId, allow: decision === "allow" });
    if (m.t === "exit") break;
  }
  return msgs;
}

describe("process sandbox, end to end", () => {
  it("runs a turn: tool call → host approval → file written → done", async () => {
    const sb = await manager.get("s1");
    const msgs = await runTurn(sb, () => sb.conn.send({ t: "start", prompt: "write hello", config: { model: "claude-fake" } }));
    const kinds = msgs.map((m) => (m.t === "event" ? m.event.type : m.t));
    expect(kinds).toContain("permission_request");
    expect(kinds.indexOf("permission_request")).toBeLessThan(kinds.indexOf("tool_result"));
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "done" });
    expect(await readFile(path.join(driver.workspaceOf("s1"), "outputs/hello.txt"), "utf8")).toBe("hi\n");
    expect(usage.length).toBeGreaterThanOrEqual(2);
    expect(model.requests.every((r) => r.path.startsWith("/v1/messages"))).toBe(true);
  }, 90_000);

  it("a follow-up message continues the same conversation", async () => {
    const sb = await manager.get("s1"); // same running sandbox
    const before = model.requests.length;
    const msgs = await runTurn(sb, () => sb.conn.send({ t: "message", text: "second task" }));
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "done" });
    const req = model.requests[before]!;
    // The resumed conversation carries the first turn's messages.
    expect(JSON.stringify(req.body.messages)).toContain("write hello");
  }, 90_000);

  it("a denied permission is reported to the agent and nothing is written", async () => {
    decision = "deny";
    await manager.stop("s1");
    await driver.destroy("s1");
    const sb = await manager.get("s1");
    const msgs = await runTurn(sb, () => sb.conn.send({ t: "start", prompt: "write hello", config: { model: "claude-fake" } }));
    const result = msgs.find((m) => m.t === "event" && m.event.type === "tool_result");
    expect(result && result.t === "event" && result.event.type === "tool_result" && result.event.ok).toBe(false);
    await expect(readFile(path.join(driver.workspaceOf("s1"), "outputs/hello.txt"))).rejects.toThrow();
    decision = "allow";
  }, 90_000);

  it("stopping keeps the workspace; destroying removes it", async () => {
    const sb = await manager.get("s2");
    const local = await mkdtemp(path.join(os.tmpdir(), "sf-put-"));
    await (await import("node:fs/promises")).writeFile(path.join(local, "in.txt"), "input");
    await sb.putFiles(local, "uploads");
    await manager.stop("s2");
    expect(await readFile(path.join(driver.workspaceOf("s2"), "uploads/in.txt"), "utf8")).toBe("input");
    await manager.destroy("s2");
    await expect(readFile(path.join(driver.workspaceOf("s2"), "uploads/in.txt"))).rejects.toThrow();
    await rm(local, { recursive: true, force: true });
  }, 60_000);
});
