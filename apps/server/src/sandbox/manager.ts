import type { TokenStore } from "../relay";
import type { Sandbox, SandboxDriver } from "./types";

export interface SandboxManagerOptions {
  driver: SandboxDriver;
  tokens: TokenStore;
  /** Relay URL as seen from inside sandboxes. */
  relayUrl: string;
  /** The browser's egress proxy URL for sandboxes; without it the browser tool isn't offered. */
  browserProxyUrl?: string;
  idleMs?: number;
  log?: (m: string) => void;
}

/**
 * Keeps at most one running sandbox per session, issues its relay token, and stops
 * sandboxes that have been idle too long. Workspaces survive a stop; the next start reuses them.
 */
export class SandboxManager {
  private running = new Map<string, { sandbox: Sandbox; lastActive: number }>();
  private starting = new Map<string, Promise<Sandbox>>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly o: SandboxManagerOptions) {}

  /** The session's running sandbox, starting one if needed. */
  async get(sessionId: string): Promise<Sandbox> {
    const r = this.running.get(sessionId);
    if (r && !r.sandbox.conn.isClosed) {
      r.lastActive = Date.now();
      return r.sandbox;
    }
    const inFlight = this.starting.get(sessionId);
    if (inFlight) return inFlight;

    const p = (async () => {
      const token = this.o.tokens.issue(sessionId);
      const sandbox = await this.o.driver.start(sessionId, { relayUrl: this.o.relayUrl, relayToken: token, ...(this.o.browserProxyUrl ? { browserProxy: this.o.browserProxyUrl } : {}) });
      await sandbox.conn.ready();
      this.running.set(sessionId, { sandbox, lastActive: Date.now() });
      return sandbox;
    })();
    this.starting.set(sessionId, p);
    try {
      return await p;
    } catch (err) {
      this.o.tokens.revoke(sessionId);
      throw err;
    } finally {
      this.starting.delete(sessionId);
    }
  }

  private keep: (sessionId: string) => boolean = () => false;

  /** Sandboxes this says to keep aren't stopped for being idle (a run waiting on the person's approval). */
  keepWhile(fn: (sessionId: string) => boolean) {
    this.keep = fn;
  }

  touch(sessionId: string) {
    const r = this.running.get(sessionId);
    if (r) r.lastActive = Date.now();
  }

  isRunning(sessionId: string) {
    return this.running.has(sessionId);
  }

  async stop(sessionId: string) {
    const r = this.running.get(sessionId);
    this.running.delete(sessionId);
    this.o.tokens.revoke(sessionId);
    if (r) await r.sandbox.stop();
  }

  async destroy(sessionId: string) {
    await this.stop(sessionId);
    await this.o.driver.destroy(sessionId);
  }

  /** Stops sandboxes idle longer than idleMs. Returns the ids stopped. */
  async gc(now = Date.now()): Promise<string[]> {
    const idle = [...this.running.entries()].filter(([id, r]) => now - r.lastActive > (this.o.idleMs ?? 30 * 60_000) && !this.keep(id)).map(([id]) => id);
    await Promise.all(idle.map((id) => this.stop(id)));
    if (idle.length) this.o.log?.(`stopped idle sandboxes: ${idle.join(", ")}`);
    return idle;
  }

  startGc(everyMs = 5 * 60_000) {
    this.timer = setInterval(() => void this.gc(), everyMs);
    this.timer.unref();
  }

  /** Call once at startup, before any sandbox starts: clears sandboxes an earlier server process left behind. */
  async removeStale(): Promise<string[]> {
    const ids = ((await this.o.driver.removeStale?.()) ?? []).filter((id) => !this.running.has(id));
    if (ids.length) this.o.log?.(`removed sandboxes left from before the restart: ${ids.join(", ")}`);
    return ids;
  }

  async shutdown() {
    clearInterval(this.timer);
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }
}
