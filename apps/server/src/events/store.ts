import type { Envelope } from "@sf/shared";

/** Append-only event log, one ordered stream per session. SQLite-backed in Stage 09. */
export interface EventStore {
  append(env: Envelope): Promise<void>;
  lastSeq(sessionId: string): Promise<number>;
  /** Events with seq > after, in order. */
  after(sessionId: string, after: number, limit?: number): Promise<Envelope[]>;
  deleteSession(sessionId: string): Promise<void>;
}

export class MemoryEventStore implements EventStore {
  private logs = new Map<string, Envelope[]>();

  async append(env: Envelope) {
    const log = this.logs.get(env.sessionId) ?? [];
    const last = log.at(-1)?.seq ?? 0;
    if (env.seq !== last + 1) throw new Error(`seq gap in ${env.sessionId}: ${last} → ${env.seq}`);
    log.push(env);
    this.logs.set(env.sessionId, log);
  }

  async lastSeq(sessionId: string) {
    return this.logs.get(sessionId)?.at(-1)?.seq ?? 0;
  }

  async after(sessionId: string, after: number, limit = 10_000) {
    const log = this.logs.get(sessionId) ?? [];
    // seq n lives at index n-1, so slicing is exact.
    return log.slice(after, after + limit);
  }

  async deleteSession(sessionId: string) {
    this.logs.delete(sessionId);
  }
}
