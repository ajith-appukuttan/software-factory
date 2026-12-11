/**
 * The whole server, end to end, through its public API only: HTTP + WebSocket in,
 * real runner and Agent SDK in a process sandbox, relay, fake model API out. No API key.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Envelope } from "@sf/shared";
import { buildApp } from "./app";
import { EventBus } from "./events/bus";
import { MemoryEventStore } from "./events/store";
import { createSandboxStack, ProcessDriver, type SandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";
import { hasToolResult, startFakeModel, type FakeModel } from "./test/fakeModel";

let dataDir: string;
let model: FakeModel;
let stack: SandboxStack;
let app: Awaited<ReturnType<typeof buildApp>>;
let http = "";
let ws = "";

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-app-e2e-"));
  model = await startFakeModel((body) => {
    const msgs = JSON.stringify(body.messages);
    if (!hasToolResult(body)) {
      // First the agent asks which name to use, then writes the file.
      return { toolUse: { name: "AskUserQuestion", input: { questions: [{ question: "Which file name?", header: "Name", multiSelect: false, options: [{ label: "hello.txt", description: "" }, { label: "hi.txt", description: "" }] }] } } };
    }
    if (!msgs.includes("File created")) {
      // The user's answer comes back inside the tool result; use the name they picked.
      const name = /hi\.txt/.test(msgs.split("Which file name")[2] ?? "") ? "hi.txt" : "hello.txt";
      const dir = (stack.driver as ProcessDriver).workspaceOf(sessionId);
      return { toolUse: { name: "Write", input: { file_path: `${dir}/outputs/${name}`, content: "made via the API\n" } } };
    }
    return { text: "Done: wrote the file you chose." };
  });
  stack = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir });
  const bus = new EventBus(new MemoryEventStore());
  const sessions = new SessionService({ sessions: new MemorySessionStore(), bus, sandboxes: stack.manager, model: "claude-fake" });
  app = await buildApp({ logger: false }, { sessions, bus });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const port = (app.server.address() as AddressInfo).port;
  http = `http://127.0.0.1:${port}`;
  ws = `ws://127.0.0.1:${port}`;
}, 30_000);

afterAll(async () => {
  await app?.close();
  await stack?.close();
  await model?.close();
  await rm(dataDir, { recursive: true, force: true });
});

let sessionId = "";
const post = (url: string, body?: object) =>
  fetch(`${http}${url}`, { method: "POST", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });

describe("server end to end", () => {
  it("create → stream → message → question → answer → file → done", async () => {
    sessionId = ((await (await post("/sessions", { title: "E2E" })).json()) as { id: string }).id;

    const events: Envelope[] = [];
    const socket = new WebSocket(`${ws}/sessions/${sessionId}/stream?after=0`);
    await new Promise((r) => (socket.onopen = r));
    const done = new Promise<void>((resolve) => {
      socket.onmessage = async (m) => {
        const env = JSON.parse(String(m.data)) as Envelope;
        events.push(env);
        if (env.event.type === "question") {
          // Answer like the UI would.
          await post(`/sessions/${sessionId}/answers/${env.event.id}`, { answers: { "Which file name?": "hello.txt" } });
        }
        if (env.event.type === "status" && (env.event.state === "done" || env.event.state === "error")) resolve();
      };
    });

    expect((await post(`/sessions/${sessionId}/messages`, { text: "Make me a file" })).status).toBe(202);
    await done;
    socket.close();

    const kinds = events.map((e) => (e.event.type === "status" ? `status:${e.event.state}` : e.event.type));
    expect(kinds).toEqual(expect.arrayContaining(["user_message", "status:running", "question", "status:waiting", "question_answered", "tool_call", "tool_result", "assistant_text", "status:done"]));
    expect(kinds.indexOf("question_answered")).toBeLessThan(kinds.lastIndexOf("tool_call"));
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));

    const dir = (stack.driver as ProcessDriver).workspaceOf(sessionId);
    expect(await readFile(path.join(dir, "outputs/hello.txt"), "utf8")).toBe("made via the API\n");

    // The answer went back to the model as the AskUserQuestion tool result.
    const secondCall = JSON.stringify(model.requests[1]?.body.messages ?? []);
    expect(secondCall).toContain('\\"Which file name?\\"=\\"hello.txt\\"');

    const detail = (await (await fetch(`${http}/sessions/${sessionId}`)).json()) as { lastSeq: number };
    expect(detail).toMatchObject({ status: "done", pendingQuestions: [] });
    expect(detail.lastSeq).toBe(events.length);
  }, 120_000);
});
