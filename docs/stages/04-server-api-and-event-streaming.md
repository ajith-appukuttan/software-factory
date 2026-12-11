# Stage 04: Server API and event streaming

> **Phase:** MVP · **Estimate:** 1 week · **Depends on:** 01, 03 · **Unblocks:** 05, 06, 09, 14

## Goal

A typed REST + WebSocket API that creates sessions, sends messages, streams the agent's events live, and replays missed events after a reconnect.

## Why

This is the contract between the React app and everything behind it. Getting the event model right here makes streaming, history, reconnects and restarts all fall out of one design ([ARCHITECTURE.md §4](../ARCHITECTURE.md#4-event-model)).

## Design

```
POST /sessions/:id/messages ─► SessionManager.send()
                                   │
                                   ├─ no runner? ─► createSandbox + attach + {t:"start"}
                                   └─ running?   ─► {t:"message"}
RunnerConnection ─► RunnerMsg ─┬─ event ──────────────► EventBus.publish()
                               ├─ permission_request ─► PermissionEngine (Stage 06)
                               └─ exit ───────────────► status event
EventBus.publish(): assign seq → save (Stage 09; in-memory for now) → broadcast to WS clients
```

## Steps

### 1. Complete the shared schemas (`packages/shared/src`)

- `events.ts`: the full `AgentEvent` union from the architecture doc, plus `Envelope { sessionId, seq, at, event }`.
- `api.ts`: request/response schemas:

```ts
export const CreateSessionRes = z.object({ id: z.string(), title: z.string().nullable(), createdAt: z.string() });
export const SendMessageReq   = z.object({ text: z.string().min(1).max(100_000), attachments: z.array(z.string()).default([]) });
export const ApprovalReq      = z.object({ allow: z.boolean() });
export const AnswerReq        = z.object({ answers: z.record(z.string()) });
export const SessionDetail    = z.object({ id: z.string(), title: z.string().nullable(), status: z.string(), lastSeq: z.number() });
```

- `runner.ts`: `HostMsg` and `RunnerMsg` schemas (shared with the sandbox runner).

### 2. Event bus (`apps/server/src/events/bus.ts`)

```ts
type Listener = (env: Envelope) => void;

export class EventBus {
  private seqs = new Map<string, number>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(private store: EventStore) {}            // in-memory now; SQLite in Stage 09

  async publish(sessionId: string, event: AgentEvent) {
    const seq = (this.seqs.get(sessionId) ?? await this.store.lastSeq(sessionId)) + 1;
    this.seqs.set(sessionId, seq);
    const env = { sessionId, seq, at: new Date().toISOString(), event };
    await this.store.append(env);                       // save BEFORE broadcast
    this.listeners.get(sessionId)?.forEach(l => l(env));
  }

  subscribe(sessionId: string, l: Listener) { /* add; return unsubscribe */ }
  replay(sessionId: string, afterSeq: number) { return this.store.after(sessionId, afterSeq); }
}
```

**Text batching:** `assistant_text` deltas arrive many times a second. Buffer them per message id and publish every 250 ms or at the end of the message.

### 3. Session manager (`apps/server/src/sessions/manager.ts`)

Responsibilities:

- `create(userId)`: id (`nanoid`), row in the store, `status: idle`.
- `send(sessionId, text, attachments)`:
  1. publish `user_message`.
  2. If no runner is attached: `createSandbox` (or reuse a stopped one), `attach`, send `{ t: "start", prompt, resume: sdkSessionId }`.
  3. If a run is active: send `{ t: "message", text }`. The runner queues it and passes it to the SDK as the next user turn (streaming input mode) or starts a new `query` with `resume` after the current one ends.
- `stop(sessionId)`: send `{ t: "stop" }`; publish `status: idle` when the runner confirms.
- Read the runner's messages in a loop:
  - `event` → `bus.publish`
  - `sdk_session` → save `sdkSessionId` on the session
  - `permission_request` → `permissions.handle(...)` (stub: allow everything until Stage 06)
  - `exit` → publish `status` (`done` or `error`), mark the runner idle

One run per session at a time; keep a `Map<sessionId, RunnerConnection>`.

### 4. Routes (`apps/server/src/routes/`)

| Method | Path | Body / query | Response |
|---|---|---|---|
| `POST` | `/sessions` | — | `CreateSessionRes` |
| `GET` | `/sessions` | `?cursor` | `{ items: SessionSummary[], next? }` |
| `GET` | `/sessions/:id` | — | `SessionDetail` |
| `GET` | `/sessions/:id/events` | `?after=0&limit=500` | `{ items: Envelope[] }` |
| `PATCH` | `/sessions/:id` | `{ title }` | `SessionDetail` |
| `DELETE` | `/sessions/:id` | — | `204` (destroys sandbox volume) |
| `POST` | `/sessions/:id/messages` | `SendMessageReq` | `202` |
| `POST` | `/sessions/:id/stop` | — | `202` |
| `POST` | `/sessions/:id/approvals/:approvalId` | `ApprovalReq` | `204` (Stage 06) |
| `POST` | `/sessions/:id/answers/:questionId` | `AnswerReq` | `204` |
| `GET` | `/sessions/:id/stream` (WS) | `?after=<seq>` | stream of `Envelope` |

Validate every body with Zod (`fastify-type-provider-zod`). Return errors as `{ error: { code, message } }`.

### 5. WebSocket stream (`routes/ws.ts`)

```ts
app.get("/sessions/:id/stream", { websocket: true }, async (socket, req) => {
  const { id } = req.params as { id: string };
  const after = Number((req.query as any).after ?? 0);
  await assertOwner(req, id);

  // 1. Subscribe first, buffering live events, so nothing is lost between replay and live.
  const buffer: Envelope[] = []; let live = false;
  const unsub = bus.subscribe(id, env => live ? socket.send(JSON.stringify(env)) : buffer.push(env));

  // 2. Replay from the store.
  let last = after;
  for (const env of await bus.replay(id, after)) { socket.send(JSON.stringify(env)); last = env.seq; }

  // 3. Flush the buffer, skipping anything already replayed, then go live.
  for (const env of buffer) if (env.seq > last) socket.send(JSON.stringify(env));
  live = true;

  const ping = setInterval(() => socket.ping(), 25_000);
  socket.on("close", () => { unsub(); clearInterval(ping); });
});
```

### 6. Questions (ask_user)

Add a custom tool `ask_user({ questions: [{ id, question, options: string[], multi?: boolean }] })` in the runner (via the SDK's in-process MCP tool helper). Its handler:

1. emits a `question` event,
2. waits for a `{ t: "answer" }` from the host,
3. returns the answers as the tool result.

The `POST /answers/:questionId` route publishes `question_answered` and forwards the answer to the runner.

### 7. Smoke-test script

`apps/server/scripts/smoke.ts`: create a session, open the WS, send "Create outputs/hello.txt containing hi", print events until `status: done`.

## Files

- `packages/shared/src/{events,api,runner}.ts`
- `apps/server/src/events/bus.ts`, `apps/server/src/events/memoryStore.ts`
- `apps/server/src/sessions/manager.ts`
- `apps/server/src/routes/{sessions,ws,approvals,answers}.ts`
- `sandbox/runner/src/tools/askUser.ts`
- `apps/server/scripts/smoke.ts`

## Tests

- **Bus:** seq has no gaps under 1,000 concurrent publishes; save happens before broadcast; replay returns events after `seq`.
- **WS:** connect mid-run with `after=N` → receives N+1… with no duplicates and no gaps (use a fake runner that emits on a timer).
- **Routes:** each returns the right status and validates bad input (`app.inject`).
- **Manager:** sending while running queues the message; `stop` ends the run.
- **Fake runner:** a test double implementing the runner protocol, so tests don't need Docker or the model.

## Done when

- [ ] The smoke script runs end to end against a real sandbox.
- [ ] Killing the WS mid-run and reconnecting with `after` loses no events.
- [ ] All route and bus tests pass in CI without Docker (fake runner).

## Risks

- **Lost events between replay and live:** solved by subscribe-then-replay-then-flush (step 5).
- **Backpressure** on slow clients: if `socket.bufferedAmount` exceeds 1 MB, close the socket; the client reconnects with `after`.
- **Multiple API instances:** handled in Stage 16 with Redis pub/sub.

## As built

What changed from the plan above while building it:

- **Questions use the SDK's built-in `AskUserQuestion` tool**, not a custom `ask_user` tool. The SDK sends it
  through the permission check; the server publishes a `question` event, sets the status to `waiting`, and
  returns the user's answers as `updatedInput.answers`. The runner needed no changes, and there is no `answer`
  message in the runner protocol.
- **The server owns the session status.** The agent's own `status` events are not forwarded; the service
  publishes `running` on send, `waiting` while a question is open, and `done` / `error` / `idle` (stopped) when
  the runner reports the run's exit. A runner that disappears mid-run becomes `error`.
- **Sandbox reuse.** The service asks the sandbox manager for the session's current sandbox on every message.
  If the manager stopped it for being idle, a new one starts and the first message is sent as `start` with
  `resume`, so the conversation continues.
- **Stores are in memory** behind `EventStore` and `SessionStore` interfaces; Stage 09 swaps in SQLite.
- **One local user** (`req.userId = "local"`) until sign-in in Stage 16. Other users' ids already return 404.
- **Tests.** `FakeRunnerDriver` runs the real runner code in-process with a scripted agent, so the service,
  routes and stream are tested over the real protocol without Docker or a model. `src/app.e2e.test.ts` drives
  the whole server over HTTP and WebSocket with the real runner and SDK against the fake model, including a
  question answered through the API.

## Next

[Stage 05: React chat UI](./05-react-chat-ui.md)
