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
- [ ] Reads run freely; every write shows an approval.
- [ ] Tokens never enter the sandbox.

## Risks

- **Google OAuth verification** for sensitive scopes takes weeks: start the app review early; use test users meanwhile.
- **Tool-list bloat:** on-demand schemas (step 4).
- **Third-party MCP server quality:** pin versions, run them yourself, and review their code before use.

## Next

[Stage 13: Browser tool](./13-browser-tool.md)
