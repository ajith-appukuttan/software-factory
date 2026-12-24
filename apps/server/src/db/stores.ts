import { redact } from "@sf/agent";
import type { AgentEvent, Envelope, SessionStatus } from "@sf/shared";
import type { AuditEntry, AuditLog } from "../audit/log";
import type { EventStore } from "../events/store";
import type { FileIndex, FileRecord } from "../files/store";
import type { SessionRecord, SessionStore } from "../sessions/store";
import { tx, type Db } from "./index";

type Row = Record<string, string | number | null>;

const toSession = (r: Row): SessionRecord => ({
  id: r.id as string, userId: r.user_id as string, title: (r.title as string | null) ?? null, status: r.status as SessionStatus,
  sdkSessionId: (r.sdk_session_id as string | null) ?? null, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
  ...(r.schedule_id ? { scheduleId: r.schedule_id as string } : {}),
});

export class SqliteSessionStore implements SessionStore {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  async insert(s: SessionRecord) {
    this.db.prepare("INSERT INTO sessions (id, user_id, title, status, sdk_session_id, created_at, updated_at, schedule_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(s.id, s.userId, s.title, s.status, s.sdkSessionId, s.createdAt, s.updatedAt, s.scheduleId ?? null);
  }
  async get(id: string) {
    const r = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
    return r && toSession(r);
  }
  async list(userId: string) {
    return (this.db.prepare("SELECT * FROM sessions WHERE user_id = ? ORDER BY updated_at DESC").all(userId) as Row[]).map(toSession);
  }
  async listByStatus(statuses: SessionStatus[]) {
    const q = `SELECT * FROM sessions WHERE status IN (${statuses.map(() => "?").join(",")})`;
    return (this.db.prepare(q).all(...statuses) as Row[]).map(toSession);
  }
  async update(id: string, patch: Partial<Pick<SessionRecord, "title" | "status" | "sdkSessionId">>) {
    const cols: string[] = [];
    const vals: (string | null)[] = [];
    const set = (col: string, v: string | null) => {
      cols.push(`${col} = ?`);
      vals.push(v);
    };
    if ("title" in patch) set("title", patch.title ?? null);
    if ("status" in patch) set("status", patch.status!);
    if ("sdkSessionId" in patch) set("sdk_session_id", patch.sdkSessionId ?? null);
    cols.push("updated_at = ?");
    vals.push(this.now().toISOString());
    this.db.prepare(`UPDATE sessions SET ${cols.join(", ")} WHERE id = ?`).run(...vals, id);
    return this.get(id);
  }
  async delete(id: string) {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }
}

export class SqliteEventStore implements EventStore {
  constructor(private readonly db: Db) {}

  async append(env: Envelope) {
    tx(this.db, () => {
      const last = this.last(env.sessionId);
      if (env.seq !== last + 1) throw new Error(`seq gap in ${env.sessionId}: ${last} → ${env.seq}`);
      this.db.prepare("INSERT INTO events (session_id, seq, type, payload, at) VALUES (?, ?, ?, ?, ?)")
        .run(env.sessionId, env.seq, env.event.type, JSON.stringify(env.event), env.at);
    });
  }
  async lastSeq(sessionId: string) {
    return this.last(sessionId);
  }
  async after(sessionId: string, after: number, limit = 10_000) {
    const rows = this.db.prepare("SELECT seq, payload, at FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sessionId, after, limit) as Row[];
    return rows.map((r): Envelope => ({ sessionId, seq: r.seq as number, at: r.at as string, event: JSON.parse(r.payload as string) as AgentEvent }));
  }
  async deleteSession(sessionId: string) {
    this.db.prepare("DELETE FROM events WHERE session_id = ?").run(sessionId);
  }
  private last(sessionId: string) {
    return ((this.db.prepare("SELECT MAX(seq) AS s FROM events WHERE session_id = ?").get(sessionId) as Row).s as number | null) ?? 0;
  }
}

const toFile = (r: Row): FileRecord => ({
  id: r.id as string, sessionId: r.session_id as string, name: r.name as string, mime: r.mime as string, size: r.size as number,
  kind: r.kind as FileRecord["kind"], ...(r.note ? { note: r.note as string } : {}), preview: r.preview as FileRecord["preview"],
  storagePath: r.storage_path as string, createdAt: r.created_at as string,
});

export class SqliteFileIndex implements FileIndex {
  constructor(private readonly db: Db) {}
  put(r: FileRecord) {
    this.db.prepare("INSERT INTO files (id, session_id, name, mime, size, kind, note, preview, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(r.id, r.sessionId, r.name, r.mime, r.size, r.kind, r.note ?? null, r.preview, r.storagePath, r.createdAt);
  }
  get(id: string) {
    const r = this.db.prepare("SELECT * FROM files WHERE id = ?").get(id) as Row | undefined;
    return r && toFile(r);
  }
  list(sessionId: string) {
    return (this.db.prepare("SELECT * FROM files WHERE session_id = ? ORDER BY created_at, rowid").all(sessionId) as Row[]).map(toFile);
  }
  deleteSession(sessionId: string) {
    this.db.prepare("DELETE FROM files WHERE session_id = ?").run(sessionId);
  }
}

export class SqliteAuditLog implements AuditLog {
  constructor(private readonly db: Db) {}
  async record(e: Omit<AuditEntry, "at" | "input"> & { input: unknown }) {
    this.db.prepare("INSERT INTO audit_log (session_id, tool, input, tier, rule, decision, decided_by, approval_id, agent, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(e.sessionId, e.tool, JSON.stringify(redact(e.input)), e.tier, e.rule, e.decision, e.decidedBy, e.approvalId ?? null, e.agent ?? null, new Date().toISOString());
  }
  async forSession(sessionId: string): Promise<AuditEntry[]> {
    return (this.db.prepare("SELECT * FROM audit_log WHERE session_id = ? ORDER BY id").all(sessionId) as Row[]).map((r) => ({
      at: r.at as string, sessionId: r.session_id as string, tool: r.tool as string, input: r.input ? JSON.parse(r.input as string) : null,
      tier: r.tier as AuditEntry["tier"], rule: r.rule as string, decision: r.decision as AuditEntry["decision"],
      decidedBy: r.decided_by as AuditEntry["decidedBy"], ...(r.approval_id ? { approvalId: r.approval_id as string } : {}),
      ...(r.agent ? { agent: r.agent as string } : {}),
    }));
  }
}
