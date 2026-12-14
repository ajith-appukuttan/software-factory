/**
 * Files end to end, no API key: upload over HTTP → real runner + Agent SDK (fake model) copies it
 * into outputs/ and calls the real send_file tool → the server copies it out, announces it, serves
 * it for download, and renders an Office preview as PDF (when LibreOffice is installed).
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
import { PdfConverter } from "./files/convert";
import { FileStore } from "./files/store";
import { createSandboxStack, type SandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { MemorySessionStore } from "./sessions/store";
import { startFakeModel, type FakeModel } from "./test/fakeModel";

const DOCX = path.resolve(import.meta.dirname, "../../../evals/tasks/docx-report/golden/turn-1/project_update.docx");
const converter = new PdfConverter();

let dataDir: string;
let model: FakeModel;
let stack: SandboxStack;
let app: Awaited<ReturnType<typeof buildApp>>;
let http = "";

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-files-e2e-"));
  model = await startFakeModel((body) => {
    const n = (JSON.stringify(body.messages).match(/"tool_result"/g) ?? []).length;
    if (n === 0) return { toolUse: { name: "Bash", input: { command: 'cp "uploads/project_update.docx" "outputs/Project update (copy).docx"' } } };
    if (n === 1) return { toolUse: { name: "mcp__sf__send_file", input: { path: "outputs/Project update (copy).docx", note: "Your update, copied" } } };
    if (n === 2) return { toolUse: { name: "mcp__sf__send_file", input: { path: "uploads/project_update.docx" } } }; // must be refused
    return { text: "Sent." };
  });
  stack = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir });
  const bus = new EventBus(new MemoryEventStore());
  const files = new FileStore(path.join(dataDir, "files"));
  const sessions = new SessionService({ sessions: new MemorySessionStore(), bus, sandboxes: stack.manager, files, model: "claude-fake" });
  app = await buildApp({ logger: false }, { sessions, bus, files, converter });
  await app.listen({ port: 0, host: "127.0.0.1" });
  http = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}, 30_000);

afterAll(async () => {
  await app?.close();
  await stack?.close();
  await model?.close();
  await rm(dataDir, { recursive: true, force: true });
}, 60_000);

describe("files end to end", () => {
  let sessionId = "";
  let delivered: Extract<Envelope["event"], { type: "file" }> | undefined;

  it("upload → agent sends a file back → download", async () => {
    sessionId = ((await (await fetch(`${http}/sessions`, { method: "POST" })).json()) as { id: string }).id;
    const original = await readFile(DOCX);
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array(original)]), "project_update.docx");
    const up = await fetch(`${http}/sessions/${sessionId}/uploads`, { method: "POST", body: fd });
    expect(up.status).toBe(201);
    const [upFile] = ((await up.json()) as { items: { id: string; mime: string; preview: string }[] }).items;
    expect(upFile).toMatchObject({ mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", preview: "pdf" });

    const socket = new WebSocket(`${http.replace("http", "ws")}/sessions/${sessionId}/stream`);
    const events: Envelope[] = [];
    const done = new Promise<void>((resolve) => {
      socket.onmessage = (m) => {
        const env = JSON.parse(String(m.data)) as Envelope;
        events.push(env);
        if (env.event.type === "status" && (env.event.state === "done" || env.event.state === "error")) resolve();
      };
    });
    await new Promise((r) => (socket.onopen = r));
    await fetch(`${http}/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Send me a copy", attachments: [upFile!.id] }),
    });
    await done;
    socket.close();

    const outputs = events.map((e) => e.event).filter((e): e is NonNullable<typeof delivered> => e.type === "file" && e.kind === "output");
    expect(outputs).toHaveLength(1); // the uploads/ attempt was refused
    delivered = outputs[0];
    expect(delivered).toMatchObject({ name: "Project update (copy).docx", note: "Your update, copied", size: original.length });

    const refused = events.map((e) => e.event).find((e) => e.type === "tool_result" && !e.ok);
    expect(refused && refused.type === "tool_result" && refused.summary).toMatch(/outputs folder/);

    const dl = await fetch(`${http}/sessions/${sessionId}/files/${delivered!.id}`);
    expect(Buffer.from(await dl.arrayBuffer()).equals(original)).toBe(true);
    expect(dl.headers.get("content-disposition")).toContain("Project%20update%20(copy).docx");
  }, 120_000);

  it.skipIf(!converter.available)("previews the Word file as a PDF", async () => {
    const res = await fetch(`${http}/sessions/${sessionId}/files/${delivered!.id}/preview.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    // Second request comes from the cache.
    const t0 = Date.now();
    const again = await fetch(`${http}/sessions/${sessionId}/files/${delivered!.id}/preview.pdf`);
    expect(again.status).toBe(200);
    await again.arrayBuffer();
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 120_000);
});
