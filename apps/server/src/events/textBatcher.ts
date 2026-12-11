import type { AgentEvent } from "@sf/shared";

/**
 * Merges streamed assistant_text deltas so the log gets one event per ~250 ms instead of
 * one per token. Order is preserved: any other event first flushes the pending text.
 */
export class TextBatcher {
  private pending: { id: string; text: string } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly emit: (ev: AgentEvent) => void,
    private readonly intervalMs = 250,
  ) {}

  push(ev: AgentEvent) {
    if (ev.type !== "assistant_text") {
      this.flush();
      this.emit(ev);
      return;
    }
    if (this.pending && this.pending.id !== ev.id) this.flush();
    if (this.pending) this.pending.text += ev.delta;
    else this.pending = { id: ev.id, text: ev.delta };
    this.timer ??= setTimeout(() => this.flush(), this.intervalMs);
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const p = this.pending;
    this.pending = null;
    if (p) this.emit({ type: "assistant_text", id: p.id, delta: p.text });
  }
}
