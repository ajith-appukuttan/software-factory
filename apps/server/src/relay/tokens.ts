import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Issues the per-session tokens sandboxes use instead of the real API key. */
export interface TokenStore {
  issue(sessionId: string): string;
  /** Session id for a valid token, or undefined. */
  lookup(token: string | undefined): string | undefined;
  revoke(sessionId: string): void;
}

/**
 * In-memory tokens, for when the relay runs inside the API server process.
 * Revoking a token cuts the sandbox off immediately.
 */
export class RelayTokens implements TokenStore {
  private bySecret = new Map<string, string>();
  private bySession = new Map<string, string>();

  issue(sessionId: string): string {
    this.revoke(sessionId);
    const token = `sfr_${randomBytes(24).toString("base64url")}`;
    this.bySecret.set(token, sessionId);
    this.bySession.set(sessionId, token);
    return token;
  }

  lookup(token: string | undefined): string | undefined {
    return token ? this.bySecret.get(token) : undefined;
  }

  revoke(sessionId: string) {
    const t = this.bySession.get(sessionId);
    if (t) this.bySecret.delete(t);
    this.bySession.delete(sessionId);
  }
}

/**
 * Signed tokens, for when the relay runs as its own service (Docker mode).
 * The API server and the relay share RELAY_SECRET; the relay verifies tokens without
 * calling back. Format: sfs_<sessionId>.<expiresUnix>.<hmac>. Tokens expire (default 12 h);
 * revoke() only affects the process that calls it, so stopped sandboxes rely on expiry
 * and on being stopped.
 */
export class SignedRelayTokens implements TokenStore {
  private revoked = new Map<string, number>(); // sessionId → revoked-at (unix s)

  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 12 * 3600,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    if (secret.length < 32) throw new Error("RELAY_SECRET must be at least 32 characters");
  }

  private sign(payload: string) {
    return createHmac("sha256", this.secret).update(payload).digest("base64url");
  }

  issue(sessionId: string): string {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) throw new Error(`unsafe session id: ${sessionId}`);
    this.revoked.delete(sessionId);
    const payload = `${sessionId}.${this.now() + this.ttlSeconds}`;
    return `sfs_${payload}.${this.sign(payload)}`;
  }

  lookup(token: string | undefined): string | undefined {
    const m = /^sfs_([A-Za-z0-9_-]{1,64})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
    if (!m) return undefined;
    const [, sessionId, exp, mac] = m as unknown as [string, string, string, string];
    const expected = Buffer.from(this.sign(`${sessionId}.${exp}`));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
    if (Number(exp) < this.now()) return undefined;
    if (this.revoked.has(sessionId)) return undefined;
    return sessionId;
  }

  revoke(sessionId: string) {
    this.revoked.set(sessionId, this.now());
  }
}
