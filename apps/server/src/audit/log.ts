import { redact } from "@sf/agent";

export interface AuditEntry {
  at: string;
  sessionId: string;
  tool: string;
  /** Tool input with secrets masked and long text cut. */
  input: unknown;
  tier: "auto" | "ask" | "never";
  rule: string;
  decision: "allow" | "deny";
  decidedBy: "policy" | "user" | "timeout" | "stopped";
  approvalId?: string;
  /** The subagent that made the call, if it wasn't the main agent. */
  agent?: string;
}

/** Every permission decision, kept for review. */
export interface AuditLog {
  record(e: Omit<AuditEntry, "at" | "input"> & { input: unknown }): Promise<void>;
  forSession(sessionId: string): Promise<AuditEntry[]>;
}

export class MemoryAuditLog implements AuditLog {
  private entries: AuditEntry[] = [];
  async record(e: Omit<AuditEntry, "at" | "input"> & { input: unknown }) {
    this.entries.push({ ...e, input: redact(e.input), at: new Date().toISOString() });
    if (this.entries.length > 100_000) this.entries.splice(0, 10_000);
  }
  async forSession(sessionId: string) {
    return this.entries.filter((e) => e.sessionId === sessionId);
  }
}
