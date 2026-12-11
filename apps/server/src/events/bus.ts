import type { AgentEvent, Envelope } from "@sf/shared";
import type { EventStore } from "./store";

export type Listener = (env: Envelope) => void;

/**
 * Numbers, saves and broadcasts session events.
 *
 * - seq starts at 1 and has no gaps per session, even with concurrent publishers
 *   (publishes for one session run one at a time).
 * - An event is saved before any listener sees it, so a client never receives an event
 *   that a later replay wouldn't also return.
 */
export class EventBus {
  private seqs = new Map<string, number>();
  private chains = new Map<string, Promise<unknown>>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(private readonly store: EventStore, private readonly now: () => Date = () => new Date()) {}

  publish(sessionId: string, event: AgentEvent): Promise<Envelope> {
    const prev = this.chains.get(sessionId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      const seq = (this.seqs.get(sessionId) ?? (await this.store.lastSeq(sessionId))) + 1;
      const env: Envelope = { sessionId, seq, at: this.now().toISOString(), event };
      await this.store.append(env);
      this.seqs.set(sessionId, seq);
      for (const l of this.listeners.get(sessionId) ?? []) {
        try {
          l(env);
        } catch {
          /* a broken listener must not stop others */
        }
      }
      return env;
    });
    this.chains.set(sessionId, next);
    void next.finally(() => {
      if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
    });
    return next;
  }

  subscribe(sessionId: string, listener: Listener): () => void {
    const set = this.listeners.get(sessionId) ?? new Set();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(sessionId);
    };
  }

  replay(sessionId: string, after: number, limit?: number) {
    return this.store.after(sessionId, after, limit);
  }

  lastSeq(sessionId: string) {
    return this.seqs.get(sessionId) ?? this.store.lastSeq(sessionId);
  }

  listenerCount(sessionId: string) {
    return this.listeners.get(sessionId)?.size ?? 0;
  }

  async forget(sessionId: string) {
    await this.chains.get(sessionId)?.catch(() => {});
    this.seqs.delete(sessionId);
    this.listeners.delete(sessionId);
    await this.store.deleteSession(sessionId);
  }
}
