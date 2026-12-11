# Stage 05: React chat UI

> **Phase:** MVP · **Estimate:** 1.5 weeks · **Depends on:** 04 · **Unblocks:** 06, 07, 08

## Goal

A three-panel React app (sessions · conversation · tasks and files) that streams the agent's work live, survives reloads and reconnects, and works on a phone.

## Why

This is the product people see. Its job is to make a long-running agent easy to follow: what it's doing now, what's done, what needs the user.

## Design

### Layout

```
┌──────────────┬──────────────────────────────────────┬────────────────┐
│ Sessions     │  Title                    ● Running  │  Tasks  3/5    │
│ + New        │──────────────────────────────────────│  ☑ Read data   │
│ ▸ Q3 report  │  You: Analyse sales.csv …            │  ◐ Build chart │
│   Pricing    │  Agent: I'll start by…               │  ◻ Write notes │
│   Invoices   │  ┌ ▸ Ran python analyse.py   ✓ ┐     │  ◻ Check work  │
│              │  └────────────────────────────┘     │────────────────│
│              │  ┌ Approval needed ───────────┐     │  Files         │
│              │  │ Send email to dana@…       │     │  📄 chart.png   │
│              │  │ [Deny]  [Allow]            │     │  📄 report.docx │
│              │  └────────────────────────────┘     │                │
│              │ ┌──────────────────────────────────┐ │                │
│              │ │ Message…              📎  [Send] │ │                │
└──────────────┴─┴──────────────────────────────────┴─┴────────────────┘
```

Under 900 px wide: one column with tabs **Chat · Tasks · Files**, and the sessions list in a drawer.

### State: the UI is a function of the events

```
WS Envelope ──► sessionStore.apply(env) ──► derived state ──► components
REST history ─┘   (same reducer)
```

- One reducer, `applyEvent(state, envelope)`, used for both history and live events.
- Ignore envelopes with `seq <= lastSeq` (duplicates after reconnect).
- No other way to change session state on the client. Optimistic UI is limited to showing the user's own message as "sending".

## Steps

### 1. Routing and data fetching

- `react-router`: `/` (sessions list + empty state), `/s/:id` (session).
- TanStack Query for REST (`/sessions`, `/sessions/:id`); the WS drives everything inside a session.

### 2. API and WebSocket clients (`src/lib/`)

`api.ts`: typed fetch helpers using the shared Zod schemas.

`ws.ts`:

```ts
export function connectSession(id: string, getLastSeq: () => number, onEnvelope: (e: Envelope) => void) {
  let ws: WebSocket | null = null; let attempt = 0; let closed = false;

  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/sessions/${id}/stream?after=${getLastSeq()}`);
    ws.onopen = () => { attempt = 0; setConn("open"); };
    ws.onmessage = m => {
      const parsed = Envelope.safeParse(JSON.parse(m.data));
      if (parsed.success) onEnvelope(parsed.data); else console.warn("bad event", parsed.error);
    };
    ws.onclose = () => {
      if (closed) return;
      setConn("reconnecting");
      setTimeout(open, Math.min(30_000, 500 * 2 ** attempt++) + Math.random() * 300);
    };
  };
  open();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && ws?.readyState !== 1) open(); });
  return () => { closed = true; ws?.close(); };
}
```

### 3. Session store (`src/stores/sessionStore.ts`)

```ts
type Item =
  | { kind: "user"; id: string; text: string; attachments: FileRef[] }
  | { kind: "assistant"; id: string; text: string; done: boolean }
  | { kind: "tool"; id: string; name: string; input: unknown; result?: { ok: boolean; summary: string }; parentId?: string }
  | { kind: "approval"; id: string; action: string; target: string; detail: string; decided?: boolean; allow?: boolean }
  | { kind: "question"; id: string; questions: Question[]; answered?: boolean }
  | { kind: "file"; id: string; name: string; mime: string; size: number };

interface SessionState {
  lastSeq: number;
  items: Item[];                  // in arrival order
  status: Status;
  tasks: Task[];
  files: FileRef[];
  conn: "open" | "reconnecting";
  apply(env: Envelope): void;
}
```

`apply` handles each event type: append text deltas to the open assistant item, attach `tool_result` to its `tool` item by id, flip approvals and questions when decided, replace `tasks` on `task_update`, and so on. Use `immer` to keep it readable.

### 4. Components (`src/components/`)

| Component | Notes |
|---|---|
| `SessionsSidebar` | List, "New", rename inline, delete with confirm; shows a dot for sessions waiting on the user |
| `SessionHeader` | Title, `StatusBadge` (Running / Waiting for you / Done / Error / Interrupted), Stop button |
| `MessageList` | Virtualised (`@tanstack/react-virtual`) once a session has hundreds of items |
| `AssistantMessage` | `react-markdown` + GFM + highlighted code; copy button on code blocks |
| `ToolCallCard` | One line ("Ran `python analyse.py`", "Read `uploads/sales.csv`", "Wrote `outputs/report.docx`") with ✓/✗; click to expand input/output. Group 3+ consecutive tool calls into "Used 5 tools ▸" |
| `ApprovalCard` | Stage 06 |
| `QuestionCard` | Radio/checkbox options plus "Other…" text field; Submit posts the answers |
| `FileCard` | Stage 08 |
| `Composer` | Auto-growing textarea; Enter sends, Shift+Enter newline; attach button (Stage 08); disabled with a hint while waiting on an approval; Stop replaces Send while running |
| `TaskPanel` | Stage 07 |
| `ConnectionBanner` | "Reconnecting…" when the WS is down |

Friendly tool labels: keep a map `toolLabel(name, input)` in one file so every card reads like a sentence.

### 5. Scroll behaviour

- Stick to the bottom while new content streams **if** the user is within 80 px of the bottom.
- If they scrolled up, show a "↓ New activity" pill instead of jumping.

### 6. Empty and error states

- No sessions: a centred composer with 4 example tasks as chips.
- Session error: the error message plus "Try again" (re-sends the last user message).
- Interrupted (after a server restart, Stage 09): "This run stopped. Resume".

### 7. Accessibility and polish

- All controls reachable by keyboard; visible focus rings.
- `aria-live="polite"` region announcing status changes and approvals.
- Dark mode with Tailwind `dark:` classes, following the system setting.
- Page title shows "● Waiting for you" when an approval is pending, so a background tab is noticeable.

## Files

- `apps/web/src/lib/{api,ws,toolLabel}.ts`
- `apps/web/src/stores/sessionStore.ts`
- `apps/web/src/components/*`
- `apps/web/src/pages/{Home,Session}.tsx`

## Tests

- **Reducer:** feed recorded event sequences (export real sessions as fixtures) and snapshot the derived state. Duplicates and out-of-order envelopes are ignored.
- **Components:** Testing Library for `ToolCallCard` labels, `QuestionCard` submit, `Composer` keyboard behaviour.
- **E2E (Playwright):** with the fake runner from Stage 04: create session → send → see streaming text → see tool card → done. Reload mid-run → history is intact and streaming resumes.

## Done when

- [ ] Any Stage 02 eval task can be run from the browser and followed to the end.
- [ ] Reload and network drop mid-run lose nothing.
- [ ] Usable at 375 px wide.
- [ ] Lighthouse accessibility score ≥ 90.

## Risks

- **Re-render storms** from fast deltas: the 250 ms server batching helps; also memoise items and keep the streaming message in its own component.
- **Huge tool outputs:** server already cuts them; the card shows the first 2 KB with "show more" fetching the rest on demand (later).

## As built

**Design.** The product is a workshop where you hand off jobs and collect finished work. Cool slate on pale
blueprint grey (`paper #EEF1F4`, `panel #FFFFFF`, `ink #1B2430`, `muted #5E6B7A`, `rule #D5DBE2`, `done #2E7D4F`,
`fail #C23B2E`), set in Archivo. Safety yellow `#F2C230` means one thing only, *this needs you*: a hazard-striped
edge on question (and later approval) cards and the dot on waiting sessions. The work column is white; the side
rails are paper. Tool calls are a quiet one-line log with a thin rule; only things that need the person get a card.
The only ambient motion is a progress line under the header while the agent works. Tokens live in
`apps/web/src/index.css`.

**State.** `src/state/view.ts` folds events into a `SessionView` with one pure function, used for both history
and live events; events at or below `lastSeq` are ignored, so reconnect replays are safe. `connectStream`
reconnects with backoff and `?after=lastSeq`.

**Differences from the plan.** No list virtualisation yet (fine for hundreds of items); approval and file cards
are placeholders until Stages 06 and 08; the Plan panel fills in once Stage 07 emits `task_update`. A `dev:fake`
server script runs the real server against a scripted fake model so the UI can be built and browser-tested without
a key. The code highlighter makes the bundle ~560 KB; split it if load time matters.

**Tests.** 17 unit and component tests (event folding, question card, message box, tool log). Playwright runs the
real server with the fake model in desktop and mobile layouts: hand off a task, answer the question, see the
markdown result, reload with history intact, rename, delete, missing-task page.

## Next

[Stage 06: Permission engine and approval cards](./06-permission-engine.md)
