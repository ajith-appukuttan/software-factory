import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EventBus } from "../events/bus";
import { FileStore } from "../files/store";
import type { SessionRecord } from "../sessions/store";
import { openDb } from "./index";
import { SqliteAuditLog, SqliteEventStore, SqliteFileIndex, SqliteSessionStore } from "./stores";

const tmpDir = () => mkdtempSync(path.join(os.tmpdir(), "sf-db-"));
const session = (id: string, userId = "u1", updatedAt = "2026-12-01T00:00:00.000Z"): SessionRecord => ({
  id, userId, title: null, status: "idle", sdkSessionId: null, createdAt: updatedAt, updatedAt,
});

describe("SQLite stores", () => {
  it("migrates a fresh database, and migrating again changes nothing", () => {
    const file = path.join(tmpDir(), "app.db");
    const db = openDb(file);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["audit_log", "connections", "events", "files", "oauth_clients", "oauth_states", "schema_migrations", "sessions"]));
    db.close();
    const again = openDb(file);
    expect((again.prepare("SELECT name FROM schema_migrations ORDER BY name").all() as { name: string }[]).map((r) => r.name)).toEqual(["001_init.sql", "002_connections.sql", "003_audit_agent.sql", "004_schedules.sql"]);
    expect((again.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
  });

  it("keeps sessions: insert, list newest first per user, update, find by status, delete", async () => {
    const db = openDb(":memory:");
    const t = 0;
    const store = new SqliteSessionStore(db, () => new Date(Date.UTC(2026, 11, 2, 0, 0, t)));
    await store.insert(session("s1"));
    await store.insert(session("s2", "u1", "2026-12-01T01:00:00.000Z"));
    await store.insert(session("s3", "u2"));
    expect((await store.list("u1")).map((s) => s.id)).toEqual(["s2", "s1"]);
    const s1 = await store.update("s1", { title: "Sales chart", status: "running", sdkSessionId: "sdk-1" });
    expect(s1).toMatchObject({ title: "Sales chart", status: "running", sdkSessionId: "sdk-1", updatedAt: "2026-12-02T00:00:00.000Z" });
    expect((await store.list("u1"))[0]!.id).toBe("s1");
    expect((await store.listByStatus(["running", "waiting"])).map((s) => s.id)).toEqual(["s1"]);
    await store.update("s1", { title: null });
    expect((await store.get("s1"))!.title).toBeNull();
    await store.delete("s1");
    expect(await store.get("s1")).toBeUndefined();
  });

  it("numbers 10,000 events across 50 sessions with no gaps, even when published concurrently", async () => {
    const db = openDb(path.join(tmpDir(), "app.db"));
    const sessions = new SqliteSessionStore(db);
    const ids = Array.from({ length: 50 }, (_, i) => `s${i}`);
    for (const id of ids) await sessions.insert(session(id));
    const bus = new EventBus(new SqliteEventStore(db));
    await Promise.all(Array.from({ length: 10_000 }, (_, i) => bus.publish(ids[i % 50]!, { type: "assistant_text", id: "m", delta: String(i) })));
    const store = new SqliteEventStore(db);
    for (const id of ids) {
      const evs = await store.after(id, 0);
      expect(evs.map((e) => e.seq)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    }
    expect((await store.after("s7", 195)).map((e) => e.seq)).toEqual([196, 197, 198, 199, 200]);
    expect(await store.lastSeq("s7")).toBe(200);
  });

  it("refuses a gap or a repeat in a session's sequence", async () => {
    const db = openDb(":memory:");
    await new SqliteSessionStore(db).insert(session("s1"));
    const store = new SqliteEventStore(db);
    const env = (seq: number) => ({ sessionId: "s1", seq, at: "2026-12-01T00:00:00.000Z", event: { type: "status" as const, state: "running" as const } });
    await store.append(env(1));
    await expect(store.append(env(1))).rejects.toThrow(/seq gap/);
    await expect(store.append(env(3))).rejects.toThrow(/seq gap/);
    expect(await store.lastSeq("s1")).toBe(1);
  });

  it("a new process reading the same file sees sessions, events and files", async () => {
    const dir = tmpDir();
    const file = path.join(dir, "app.db");
    {
      const db = openDb(file);
      await new SqliteSessionStore(db).insert({ ...session("s1"), title: "Board update" });
      await new EventBus(new SqliteEventStore(db)).publish("s1", { type: "user_message", id: "m1", text: "hello", attachments: [] });
      const files = new FileStore(path.join(dir, "files"), new SqliteFileIndex(db));
      const tmp = await files.tmpPath("s1");
      writeFileSync(tmp, "a,b\n1,2\n");
      await files.add({ sessionId: "s1", tmpPath: tmp, name: "data.csv", kind: "upload" });
      // No close: as if the process was killed.
    }
    const db = openDb(file);
    expect((await new SqliteSessionStore(db).get("s1"))!.title).toBe("Board update");
    expect((await new SqliteEventStore(db).after("s1", 0)).map((e) => e.event.type)).toEqual(["user_message"]);
    const files = new FileStore(path.join(dir, "files"), new SqliteFileIndex(db));
    const [f] = files.list("s1");
    expect(f).toMatchObject({ name: "data.csv", mime: "text/csv", size: 8, kind: "upload", preview: "inline" });
    expect(files.get("s1", f!.id)).toBeDefined();
    expect(files.get("other", f!.id)).toBeUndefined();
  });

  it("deleting a session removes its events and file records", async () => {
    const db = openDb(":memory:");
    const sessions = new SqliteSessionStore(db);
    await sessions.insert(session("s1"));
    await new EventBus(new SqliteEventStore(db)).publish("s1", { type: "status", state: "running" });
    new SqliteFileIndex(db).put({ id: "f1", sessionId: "s1", name: "a.txt", mime: "text/plain", size: 1, kind: "upload", preview: "inline", storagePath: "/x", createdAt: "2026-12-01T00:00:00.000Z" });
    await sessions.delete("s1");
    expect((db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n).toBe(0);
  });

  it("keeps the audit log with secrets masked", async () => {
    const audit = new SqliteAuditLog(openDb(":memory:"));
    await audit.record({ sessionId: "s1", tool: "Bash", input: { command: "curl -H 'Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz'" }, tier: "ask", rule: "network", decision: "deny", decidedBy: "user", approvalId: "a1" });
    const [e] = await audit.forSession("s1");
    expect(e).toMatchObject({ tool: "Bash", tier: "ask", decision: "deny", decidedBy: "user", approvalId: "a1" });
    expect(JSON.stringify(e!.input)).not.toContain("abcdefghijklmnop");
  });
});
