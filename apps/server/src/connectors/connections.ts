import { randomBytes } from "node:crypto";
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Db } from "../db";
import type { TokenCipher } from "../crypto/tokens";
import type { ConnectorDef, StaticAuth } from "./registry";

export type ConnectionStatus = "connected" | "needs_reauth" | "not_connected";

/** A connector as the settings page shows it. */
export interface ConnectionInfo {
  id: string;
  name: string;
  description: string;
  scopes: string[];
  status: ConnectionStatus;
  account?: string;
  connectedAt?: string;
}

/** The sign-in link is bad, used or expired: the callback answers 400. */
export class BadStateError extends Error {}
/** The connection can't be used until the person signs in again. */
export class ReauthNeededError extends Error {
  constructor(public readonly connectorId: string, message = `${connectorId} needs reconnecting`) {
    super(message);
  }
}

interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  /** Epoch ms, if the provider said when it expires. */
  expires_at?: number;
}

/** Endpoints and client for one connector's sign-in, resolved (and for Notion, registered) once. */
interface AuthContext {
  authServer: string;
  metadata: AuthorizationServerMetadata;
  client: OAuthClientInformationMixed;
  /** RFC 8707 resource, sent when the server published protected-resource metadata. */
  resource?: URL;
  extraParams?: Record<string, string>;
  revocationEndpoint?: string;
}

const STATE_TTL_MS = 10 * 60_000;
const REFRESH_WITHIN_MS = 2 * 60_000;

/** Only same-site paths: a sign-in can never send someone off to another site. */
export function safeReturnTo(v: unknown): string {
  return typeof v === "string" && /^\/(?![/\\])[^\s]*$/.test(v) ? v : "/settings/connections";
}

/** The email in an OpenID id_token, for display only (the token came straight from the provider over TLS). */
function emailFromIdToken(idToken?: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split(".")[1]!, "base64url").toString("utf8")) as { email?: unknown };
    return typeof payload.email === "string" ? payload.email : undefined;
  } catch {
    return undefined;
  }
}

export interface ConnectionsOptions {
  db: Db;
  cipher: TokenCipher;
  connectors: ConnectorDef[];
  /** Public base URL of this API, for the OAuth callback (e.g. https://app.example.com/api). */
  redirectBase: string;
  /** Public URL of the web app, where people land after signing in. */
  appUrl: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

/**
 * The person's connected apps: OAuth sign-in (PKCE; static clients or discovery with dynamic client
 * registration), encrypted token storage, refresh before expiry, and disconnecting.
 */
export class Connections {
  private readonly contexts = new Map<string, Promise<AuthContext>>();
  private readonly refreshing = new Map<string, Promise<string>>();

  constructor(private readonly o: ConnectionsOptions) {}

  get connectors(): ConnectorDef[] {
    return this.o.connectors;
  }

  def(id: string): ConnectorDef | undefined {
    return this.o.connectors.find((c) => c.id === id);
  }

  private now() {
    return this.o.now?.() ?? new Date();
  }

  private redirectUri(id: string) {
    return `${this.o.redirectBase.replace(/\/$/, "")}/connections/${id}/callback`;
  }

  list(userId: string): ConnectionInfo[] {
    const rows = new Map(
      (this.o.db.prepare("SELECT connector_id, status, account, created_at FROM connections WHERE user_id = ?").all(userId) as {
        connector_id: string; status: ConnectionStatus; account: string | null; created_at: string;
      }[]).map((r) => [r.connector_id, r]),
    );
    return this.o.connectors.map((c) => {
      const r = rows.get(c.id);
      return {
        id: c.id, name: c.name, description: c.description,
        scopes: c.scopes.map((s) => s.plain).filter((p) => p !== "Know it's you"),
        status: r?.status ?? "not_connected",
        ...(r?.account ? { account: r.account } : {}),
        ...(r ? { connectedAt: r.created_at } : {}),
      };
    });
  }

  /** Connectors this person can use right now. */
  connected(userId: string): ConnectorDef[] {
    const ids = new Set((this.o.db.prepare("SELECT connector_id FROM connections WHERE user_id = ? AND status = 'connected'").all(userId) as { connector_id: string }[]).map((r) => r.connector_id));
    return this.o.connectors.filter((c) => ids.has(c.id));
  }

  /** Starts a sign-in: returns the provider's authorization URL to send the person to. */
  async start(userId: string, id: string, returnTo?: string): Promise<string> {
    const def = this.def(id);
    if (!def) throw new BadStateError(`unknown connector ${id}`);
    const ctx = await this.context(def);
    const state = randomBytes(24).toString("base64url");
    const scope = def.scopes.map((s) => s.scope).filter(Boolean).join(def.auth.kind === "static" && def.id === "slack" ? "," : " ");
    const { authorizationUrl, codeVerifier } = await startAuthorization(ctx.authServer, {
      metadata: ctx.metadata,
      clientInformation: ctx.client,
      redirectUrl: this.redirectUri(id),
      scope: scope || undefined,
      state,
      resource: ctx.resource,
    });
    // Slack's user-token flow takes the scopes as user_scope.
    if (def.id === "slack" && scope) {
      authorizationUrl.searchParams.delete("scope");
      authorizationUrl.searchParams.set("user_scope", scope);
    }
    for (const [k, v] of Object.entries(ctx.extraParams ?? {})) authorizationUrl.searchParams.set(k, v);
    this.o.db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").run(this.now().toISOString());
    this.o.db
      .prepare("INSERT INTO oauth_states (state, user_id, connector_id, code_verifier_enc, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(state, userId, id, this.o.cipher.encrypt(codeVerifier, `state:${state}`), safeReturnTo(returnTo), new Date(this.now().getTime() + STATE_TTL_MS).toISOString());
    return authorizationUrl.toString();
  }

  /**
   * Finishes a sign-in. The state must be one this server issued, for this connector, unexpired and
   * unused (it's deleted on first use). Returns where to send the person next.
   */
  async callback(id: string, q: { state?: string; code?: string; error?: string; error_description?: string }): Promise<{ returnTo: string; userId: string }> {
    if (!q.state) throw new BadStateError("missing state");
    const row = this.o.db.prepare("SELECT * FROM oauth_states WHERE state = ?").get(q.state) as
      | { state: string; user_id: string; connector_id: string; code_verifier_enc: string; return_to: string; expires_at: string }
      | undefined;
    this.o.db.prepare("DELETE FROM oauth_states WHERE state = ?").run(q.state);
    if (!row || row.connector_id !== id) throw new BadStateError("unknown or already used sign-in");
    if (row.expires_at < this.now().toISOString()) throw new BadStateError("the sign-in took too long; start again");
    if (q.error) throw new Error(q.error_description || q.error);
    if (!q.code) throw new BadStateError("missing code");
    const def = this.def(id)!;
    const ctx = await this.context(def);
    const tokens = await exchangeAuthorization(ctx.authServer, {
      metadata: ctx.metadata,
      clientInformation: ctx.client,
      authorizationCode: q.code,
      codeVerifier: this.o.cipher.decrypt(row.code_verifier_enc, `state:${row.state}`),
      redirectUri: this.redirectUri(id),
      resource: ctx.resource,
      fetchFn: this.o.fetchFn,
    });
    this.save(row.user_id, id, tokens, emailFromIdToken(tokens.id_token));
    return { returnTo: row.return_to, userId: row.user_id };
  }

  /** A usable access token, refreshed first if it expires within two minutes (or `force`). */
  async accessToken(userId: string, id: string, opts: { force?: boolean } = {}): Promise<string> {
    const row = this.row(userId, id);
    if (!row) throw new ReauthNeededError(id, `${id} isn't connected`);
    if (row.status === "needs_reauth") throw new ReauthNeededError(id);
    const t = JSON.parse(this.o.cipher.decrypt(row.tokens_enc, `${userId}:${id}`)) as StoredTokens;
    const fresh = t.expires_at === undefined || t.expires_at - this.now().getTime() > REFRESH_WITHIN_MS;
    if (fresh && !opts.force) return t.access_token;
    if (!t.refresh_token) {
      if (!opts.force && t.expires_at! > this.now().getTime()) return t.access_token;
      this.markNeedsReauth(userId, id);
      throw new ReauthNeededError(id);
    }
    // One refresh at a time per connection.
    const key = `${userId}:${id}`;
    if (!this.refreshing.has(key)) {
      this.refreshing.set(key, this.refresh(userId, id, t.refresh_token).finally(() => this.refreshing.delete(key)));
    }
    return this.refreshing.get(key)!;
  }

  private async refresh(userId: string, id: string, refreshToken: string): Promise<string> {
    const def = this.def(id)!;
    try {
      const ctx = await this.context(def);
      const tokens = await refreshAuthorization(ctx.authServer, { metadata: ctx.metadata, clientInformation: ctx.client, refreshToken, resource: ctx.resource, fetchFn: this.o.fetchFn });
      // Providers that don't rotate refresh tokens leave it out: keep the old one.
      this.save(userId, id, { ...tokens, refresh_token: tokens.refresh_token ?? refreshToken });
      return tokens.access_token;
    } catch (err) {
      this.markNeedsReauth(userId, id);
      throw new ReauthNeededError(id, `${def.name} needs reconnecting (refresh failed: ${err instanceof Error ? err.message : err})`);
    }
  }

  markNeedsReauth(userId: string, id: string) {
    this.o.db.prepare("UPDATE connections SET status = 'needs_reauth', updated_at = ? WHERE user_id = ? AND connector_id = ?").run(this.now().toISOString(), userId, id);
  }

  /** Revokes the token at the provider when it supports that, then forgets the connection. */
  async disconnect(userId: string, id: string): Promise<void> {
    const row = this.row(userId, id);
    if (!row) return;
    const def = this.def(id);
    try {
      const ctx = def && (await this.context(def));
      const endpoint = ctx?.revocationEndpoint;
      if (endpoint) {
        const t = JSON.parse(this.o.cipher.decrypt(row.tokens_enc, `${userId}:${id}`)) as StoredTokens;
        await (this.o.fetchFn ?? fetch)(endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: t.refresh_token ?? t.access_token }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined);
      }
    } finally {
      this.o.db.prepare("DELETE FROM connections WHERE user_id = ? AND connector_id = ?").run(userId, id);
    }
  }

  private row(userId: string, id: string) {
    return this.o.db.prepare("SELECT * FROM connections WHERE user_id = ? AND connector_id = ?").get(userId, id) as
      | { status: ConnectionStatus; tokens_enc: string; account: string | null }
      | undefined;
  }

  private save(userId: string, id: string, tokens: OAuthTokens, account?: string) {
    const stored: StoredTokens = {
      access_token: tokens.access_token,
      token_type: tokens.token_type,
      ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
      ...(tokens.expires_in !== undefined ? { expires_at: this.now().getTime() + Number(tokens.expires_in) * 1000 } : {}),
    };
    const now = this.now().toISOString();
    this.o.db
      .prepare(
        `INSERT INTO connections (user_id, connector_id, status, account, scopes, tokens_enc, created_at, updated_at)
         VALUES (?, ?, 'connected', ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, connector_id) DO UPDATE SET status = 'connected', account = COALESCE(excluded.account, connections.account),
           scopes = COALESCE(excluded.scopes, connections.scopes), tokens_enc = excluded.tokens_enc, updated_at = excluded.updated_at`,
      )
      .run(userId, id, account ?? null, tokens.scope ?? null, this.o.cipher.encrypt(JSON.stringify(stored), `${userId}:${id}`), now, now);
  }

  /** Endpoints and client for a connector, resolved once (discovery and registration hit the network). */
  private context(def: ConnectorDef): Promise<AuthContext> {
    if (!this.contexts.has(def.id)) {
      const p = this.resolve(def).catch((err) => {
        this.contexts.delete(def.id);
        throw err;
      });
      this.contexts.set(def.id, p);
    }
    return this.contexts.get(def.id)!;
  }

  private async resolve(def: ConnectorDef): Promise<AuthContext> {
    if (def.auth.kind === "static") {
      const a: StaticAuth = def.auth;
      return {
        authServer: a.issuer,
        metadata: {
          issuer: a.issuer,
          authorization_endpoint: a.authorizationEndpoint,
          token_endpoint: a.tokenEndpoint,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
          grant_types_supported: ["authorization_code", "refresh_token"],
        },
        client: { client_id: a.clientId, client_secret: a.clientSecret },
        extraParams: a.extraParams,
        revocationEndpoint: a.revocationEndpoint,
      };
    }
    const info = await discoverOAuthServerInfo(def.url, { fetchFn: this.o.fetchFn });
    if (!info.authorizationServerMetadata) throw new Error(`${def.name} didn't publish OAuth metadata`);
    const resource = info.resourceMetadata?.resource ? new URL(info.resourceMetadata.resource) : undefined;
    const ctxBase = {
      authServer: info.authorizationServerUrl,
      metadata: info.authorizationServerMetadata,
      resource,
      revocationEndpoint: (info.authorizationServerMetadata as { revocation_endpoint?: string }).revocation_endpoint,
    };
    const saved = this.o.db.prepare("SELECT issuer, client_info_enc FROM oauth_clients WHERE connector_id = ?").get(def.id) as { issuer: string; client_info_enc: string } | undefined;
    if (saved && saved.issuer === info.authorizationServerMetadata.issuer) {
      return { ...ctxBase, client: JSON.parse(this.o.cipher.decrypt(saved.client_info_enc, `client:${def.id}`)) };
    }
    const client = await registerClient(info.authorizationServerUrl, {
      metadata: info.authorizationServerMetadata,
      clientMetadata: {
        client_name: "Software Factory",
        redirect_uris: [this.redirectUri(def.id)],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_post",
      },
      fetchFn: this.o.fetchFn,
    });
    this.o.db
      .prepare("INSERT INTO oauth_clients (connector_id, issuer, client_info_enc, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (connector_id) DO UPDATE SET issuer = excluded.issuer, client_info_enc = excluded.client_info_enc, created_at = excluded.created_at")
      .run(def.id, info.authorizationServerMetadata.issuer, this.o.cipher.encrypt(JSON.stringify(client), `client:${def.id}`), this.now().toISOString());
    return { ...ctxBase, client };
  }
}
