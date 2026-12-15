/**
 * Persistence end to end, no API key: a real runner + Agent SDK (fake model) does a turn; the
 * server process is replaced by a new one on the same data folder; the history, files and title
 * are still there, and a follow-up continues the same agent conversation (the SDK's transcript
 * is kept in the workspace, so the new runner can resume it).
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Envelope } from "@sf/shared";
import { openDb } from "./db";
import { SqliteAuditLog, SqliteEventStore, SqliteFileIndex, SqliteSessionStore } from "./db/stores";
import { EventBus } from "./events/bus";
import { FileStore } from "./files/store";
import { createSandboxStack, type SandboxStack } from "./sandbox";
import { SessionService } from "./sessions/service";
import { modelTitler } from "./sessions/title";
import { startFakeModel } from "./test/fakeModel";

const dataDir = await mkdtemp(path.join(os.tmpdir(), "sf-persist-e2e-"));
const model = await startFakeModel((body) => {
  if (JSON.stringify(body.system ?? "").includes("You name tasks")) return { text: "Remembered number task" };
  const msgs = JSON.stringify(body.messages);
  if (!msgs.includes("What number did I give you")) return { text: "Got it: 4417." };
  // Only answerable if the earlier turn is in the conversation the SDK sent.
  return { text: msgs.includes("Remember the number 4417") ? "You gave me 4417." : "I don't know." };
});
const stacks: SandboxStack[] = [];

async function boot() {
  const env = { ANTHROPIC_API_KEY: "sk-fake", RELAY_UPSTREAM: model.url, DATA_DIR: dataDir };
  const stack = await createSandboxStack(env);
  stacks.push(stack);
  const db = openDb(path.join(dataDir, "app.db"));
  const bus = new EventBus(new SqliteEventStore(db));
  const files = new FileStore(path.join(dataDir, "files"), new SqliteFileIndex(db));
  const svc = new SessionService({
    sessions: new SqliteSessionStore(db), bus, sandboxes: stack.manager, files, audit: new SqliteAuditLog(db), model: "claude-fake",
    titler: modelTitler({ apiKey: "sk-fake", model: "claude-fake-fast", baseUrl: model.url }),
  });
  await stack.manager.removeStale();
  await svc.recover();
  const until = (id: string) =>
    new Promise<void>((resolve) => {
      const off = bus.subscribe(id, (e) => e.event.type === "status" && ["done", "error"].includes(e.event.state) && (off(), resolve()));
    });
  return { stack, svc, bus, until };
}

afterAll(async () => {
  for (const s of stacks) await s.close();
  await model.close();
  await rm(dataDir, { recursive: true, force: true });
}, 60_000);

describe("persistence end to end", () => {
  it("history and the agent's memory of the conversation survive a server restart", async () => {
    const a = await boot();
    const s = await a.svc.create("local");
    let done = a.until(s.id);
    await a.svc.send("local", s.id, { text: "Remember the number 4417.", attachments: [] });
    await done;
    await new Promise((r) => setTimeout(r, 300)); // let the title arrive
    await a.svc.shutdown();
    await a.stack.close();

    const b = await boot();
    const history = (await b.bus.replay(s.id, 0)).map((e: Envelope) => e.event);
    expect(history.filter((e) => e.type === "assistant_text").map((e) => (e as { delta: string }).delta).join("")).toContain("4417");
    expect((await b.svc.detail("local", s.id)).title).toBe("Remembered number task");

    done = b.until(s.id);
    await b.svc.send("local", s.id, { text: "What number did I give you?", attachments: [] });
    await done;
    const after = (await b.bus.replay(s.id, 0)).map((e: Envelope) => e.event);
    const text = after.filter((e) => e.type === "assistant_text").map((e) => (e as { delta: string }).delta).join("");
    expect(text).toContain("You gave me 4417.");
    expect(after.at(-1)).toEqual({ type: "status", state: "done" });
  }, 120_000);
});
