import type { SessionStatus, SessionSummary } from "@sf/shared";

export interface SessionRecord extends SessionSummary {
  userId: string;
  sdkSessionId: string | null;
}


/** Session metadata. */
export interface SessionStore {
  insert(s: SessionRecord): Promise<void>;
  get(id: string): Promise<SessionRecord | undefined>;
  list(userId: string): Promise<SessionRecord[]>;
  /** Sessions in any of these states, across users (for recovery after a restart). */
  listByStatus(statuses: SessionStatus[]): Promise<SessionRecord[]>;
  update(id: string, patch: Partial<Pick<SessionRecord, "title" | "status" | "sdkSessionId">>): Promise<SessionRecord | undefined>;
  delete(id: string): Promise<void>;
}

export class MemorySessionStore implements SessionStore {
  private rows = new Map<string, SessionRecord>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  async insert(s: SessionRecord) {
    this.rows.set(s.id, { ...s });
  }
  async get(id: string) {
    const r = this.rows.get(id);
    return r && { ...r };
  }
  async list(userId: string) {
    return [...this.rows.values()].filter((r) => r.userId === userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((r) => ({ ...r }));
  }
  async listByStatus(statuses: SessionStatus[]) {
    return [...this.rows.values()].filter((r) => statuses.includes(r.status)).map((r) => ({ ...r }));
  }
  async update(id: string, patch: Partial<Pick<SessionRecord, "title" | "status" | "sdkSessionId">>) {
    const r = this.rows.get(id);
    if (!r) return undefined;
    Object.assign(r, patch, { updatedAt: this.now().toISOString() });
    return { ...r };
  }
  async delete(id: string) {
    this.rows.delete(id);
  }
}

export const isTerminal = (s: SessionStatus) => s === "done" || s === "error" || s === "idle" || s === "interrupted";
