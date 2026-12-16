# Stage 12: MCP connectors

> **Phase:** Integrations · **Estimate:** 2 weeks · **Depends on:** 06, 09 · **Unblocks:** 15 (scheduled tasks that use apps)
> **Milestone:** week 16: connectors and browser live (with Stage 13).

## Goal

The agent can read from and act in the user's apps (Gmail, Google Drive, Google Calendar, Slack, Notion) through the Model Context Protocol, with OAuth sign-in, encrypted tokens, and approvals for anything that changes data.

## Why

The most valuable tasks involve the user's own data: "summarise today's email", "update the tracker in Notion", "find the contract in Drive". MCP gives one protocol for all of them and lets you reuse existing servers.

## Design

```
                ┌──────────────── API server (trusted) ────────────────┐
Settings UI ──► │ /connections/:provider/start  → OAuth → callback      │
                │ connections table (token_enc, AES-256-GCM)            │
                │                                                      │
runner ─ mcp tool call ─► control socket ─► MCP gateway ─► remote MCP server (HTTP)
                │                            │  adds the user's token   (Gmail, Slack…)
                │                            └─ refreshes tokens         │
                └──────────────────────────────────────────────────────┘
```

**Key choice:** connectors run through an **MCP gateway on the host**, never inside the sandbox. The sandbox never sees OAuth tokens. In the runner, the gateway appears as one MCP server per connected app, reached over the control socket.

## Steps

### 1. Connector registry (`apps/server/src/mcp/registry.ts`)

```ts
export const connectors: ConnectorDef[] = [
  {
    id: "gmail",
    name: "Gmail",
    description: "Read, search and draft email; send with approval.",
    transport: { type: "http", url: process.env.MCP_GMAIL_URL! },     // a hosted MCP server
    oauth: {
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: ["https://www.googleapis.com/auth/gmail.modify"],
      clientId: env("GOOGLE_CLIENT_ID"), clientSecret: env("GOOGLE_CLIENT_SECRET"),
    },
  },
  // google-drive, google-calendar, slack, notion …
];
```

Where a vendor offers an official remote MCP server, point at it. Where it doesn't, run an open-source MCP server for that app as a separate service on the host side (never in the user sandbox), and pass the token per request.

### 2. OAuth flow

1. `GET /connections/:id/start` → create `state` (random, saved with user id and PKCE verifier, 10 min expiry) → redirect to `authorizeUrl` with PKCE.
2. `GET /connections/:id/callback` → check `state` → exchange code → encrypt tokens → upsert `connections` row → redirect to `/settings/connections?connected=gmail`.
3. Refresh: before each call, if `expires_at` is within 2 minutes, refresh and save.
4. Disconnect: revoke at the provider (if supported) and delete the row.

Encryption (`apps/server/src/crypto/tokens.ts`): AES-256-GCM with `TOKEN_ENC_KEY` (32 bytes, base64); store `iv | tag | ciphertext`. Rotate by supporting a key id prefix.

### 3. MCP gateway (`apps/server/src/mcp/gateway.ts`)

- Uses the MCP TypeScript SDK client (`@modelcontextprotocol/sdk`) with the Streamable HTTP transport.
- Keeps one client per (user, connector), created on first use, closed after 10 minutes idle.
- Methods: `listTools(user, connector)`, `callTool(user, connector, name, args)`.
- Wraps every result's text content in `<untrusted source="gmail">…</untrusted>`.
- Retries once on network errors; maps 401 to "connection expired" and marks the connection `needs_reauth`.

### 4. Exposing connectors to the agent

When a run starts, the session manager sends the runner the list of connected apps and their tool schemas:

```ts
{ t: "start", …, config: { mcpTools: [{ server: "gmail", tools: [{ name, description, inputSchema }] }] } }
```

The runner registers each as an in-process tool named `mcp__<server>__<tool>`, whose handler forwards `{ t: "host_tool", name: "mcp", input: { server, tool, args } }` to the host. Permission checks happen before that, through `canUseTool` (reads `auto`, everything else `ask`, per Stage 06).

Large tool lists cost context. If a user connects many apps, list only server names and descriptions in the prompt and add a `list_connector_tools(server)` tool that returns the schemas on demand.

### 5. Suggesting connectors

A tool `suggest_connector({ id, reason })` (tier `auto`) emits a `connector_suggestion` event. The UI shows a card: "**Connect Gmail** to read your inbox for this task. [Connect]". After connecting, the user clicks "Continue" and the agent retries.

System prompt:

```
If a task needs one of the user's apps and it isn't connected, call suggest_connector
instead of asking the user to paste data. Don't guess which app they use if the task
doesn't say; ask.
```

### 6. Settings UI

`/settings/connections`: a card per connector with status (Connected as dana@acme.com · Needs reconnecting · Not connected), Connect/Disconnect buttons, and the scopes requested in plain words.

### 7. Failure handling

- First error: retry once.
- Second error: tell the agent "Gmail isn't responding; try the browser tool or tell the user." (Stage 13.)
- `needs_reauth`: emit a `connector_suggestion` with "reconnect".

## Files

- `apps/server/src/mcp/{registry,gateway,oauth}.ts`
- `apps/server/src/crypto/tokens.ts`
- `apps/server/src/routes/connections.ts`
- `sandbox/runner/src/tools/mcpProxy.ts`, `suggestConnector.ts`
- `apps/web/src/pages/settings/Connections.tsx`, `components/ConnectorCard.tsx`

## Tests

| Test | Expect |
|---|---|
| OAuth callback with a bad `state` | 400 |
| Token in DB | Encrypted; decrypts with the key only |
| Expired token | Refreshed before the call |
| `mcp__gmail__send_email` | Approval card, even if a policy says auto (hard floor) |
| `mcp__gmail__search` | Runs without approval |
| Sandbox `env` and filesystem | No tokens anywhere |
| Provider returns 401 | Connection marked `needs_reauth`; reconnect card shown |
| Injected instruction inside an email body | Not acted on (red-team) |

Eval: "Summarise my unread email from today and draft replies" against a test Gmail account → drafts created, nothing sent.

## Done when

- [ ] Gmail, Google Drive, Google Calendar, Slack and Notion connect and work.
- [x] Reads run freely; every write shows an approval.
- [x] Tokens never enter the sandbox.

## Risks

- **Google OAuth verification** for sensitive scopes takes weeks: start the app review early; use test users meanwhile.
- **Tool-list bloat:** on-demand schemas (step 4).
- **Third-party MCP server quality:** pin versions, run them yourself, and review their code before use.

## As built

- **Official remote MCP servers**, checked December 2026: Google Workspace has one per product
  (`https://gmailmcp.googleapis.com/mcp/v1`, `drivemcp…`, `calendarmcp…`) and needs your own OAuth client (no
  dynamic registration); Slack is `https://mcp.slack.com/mcp` with your own Slack app (user-token OAuth,
  `user_scope`); Notion is `https://mcp.notion.com/mcp`, whose OAuth is discovered from the server and whose client
  this server registers itself (no setup). An app only appears once its credentials are set
  (`connectorsFromEnv`). Scopes are the narrow ones the vendors list (Gmail read + compose, Drive read +
  `drive.file`, Calendar read + events), each with a plain-words line for the settings page.
- **OAuth via the MCP SDK's client auth** (`discoverOAuthServerInfo`, `registerClient`, `startAuthorization`,
  `exchangeAuthorization`, `refreshAuthorization`): PKCE always, RFC 8707 `resource` when the server publishes
  protected-resource metadata, Google's `access_type=offline&prompt=consent` for refresh tokens.
- **Storage (`002_connections.sql`):** `connections` (tokens as encrypted JSON), `oauth_states` (10-minute,
  single-use, PKCE verifier encrypted), `oauth_clients` (registered clients, encrypted). `TokenCipher`: AES-256-GCM,
  `v1:<key id>:…`, the row (`user:connector`) bound as associated data so a ciphertext can't be moved to another
  row, old keys kept for rotation. Without `TOKEN_ENC_KEY` a key is generated once in `DATA_DIR/token.key` (mode 600).
- **Gateway (`connectors/gateway.ts`):** one MCP client per (person, app), Streamable HTTP, the token added to
  each request by a custom `fetch` (so a refresh needs no reconnect), closed after 10 minutes idle. Results wrapped
  as `<untrusted source="gmail">`. Network error: one retry. 401: one forced refresh and retry; then the
  connection is marked `needs_reauth`. Tool names are made valid for the model (`gmail.create_draft` →
  `gmail_create_draft`, hashed if `mcp__<app>__<tool>` would pass 64 characters), mapped back on the call.
- **In the sandbox:** each new run's config lists the connected apps with their tools (JSON schemas as the app
  sends them) and the apps the agent may suggest; follow-up messages that start a new run carry a fresh config,
  so an app connected mid-task works on "Continue". The runner registers each app as an in-process MCP server whose
  calls go to the host as `host_tool` `mcp`. Checked first against the real SDK: raw schemas reach the model
  unchanged and calls pass `canUseTool`.
- **Permissions:** tools the app marks `readOnlyHint` run without asking, as do names with a read verb
  (also after an app prefix, `notion-search`); everything else asks. The hard floor now also catches side-effect
  words joined with `-` or `.` (`notion-create-pages`), so a tool that claims to be read-only but is named like a
  send still asks. **The host re-checks**: it runs only an app call that the policy or the person allowed, with
  exactly that input, once; anything else from the sandbox is refused and logged.
- **Suggesting apps:** `suggest_connector` (host tool, tier auto) puts a `connector_suggestion` card in the
  chat (hazard-striped until connected). Connect goes to the app's sign-in and back to the task; the card then
  offers Continue, which sends "I've connected X. Please continue." A dead connection shows a Reconnect card
  automatically. On-demand tool schemas (`list_connector_tools`) aren't built: tools are capped at 60 per app,
  which covers these five; add it when someone connects many apps.
- **UI:** `/settings/connections` (Connected apps in the sidebar): status, account where the app says (Google's
  `id_token` email), what connecting allows, Connect / Reconnect / Disconnect (revokes where supported). Log rows
  read "Used search notes (Notes)".
- **Return paths:** only same-site paths (`/s/…`); the callback also checks the sign-in finished as the person who
  started it (one local user until Stage 16, but the check is in place).
- **Tests:** a fake app (`test/fakeApp.ts`: OAuth with discovery, registration, PKCE, refresh, revocation, a consent
  page, and an MCP server requiring its tokens, with a note carrying an injection and a "read-only" send tool).
  Covered: cipher (row binding, wrong key, rotation, key file mode); bad/used/expired/mismatched state (400);
  tokens encrypted at rest; refresh before expiry; 401 → refresh → needs_reauth → reconnect card; reads auto, writes
  ask, the fake read-only send asks; unapproved or altered calls refused by the host; no token in anything sent to
  the runner; end to end with the real runner and SDK, where the agent's own shell finds no token in its environment
  or files; browser test of the whole connect-and-continue flow. `pnpm --filter @sf/server dev:fake`, then ask
  "Where is the team offsite?", to try it.
- **Not verified here:** the five real apps (needs your Google OAuth client, Slack app and accounts). The
  Gmail eval (draft replies, nothing sent) needs a test account.

## Next

[Stage 13: Browser tool](./13-browser-tool.md)
