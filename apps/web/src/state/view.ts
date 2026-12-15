import type { AgentEventOf, Envelope, Question, SessionStatus, Task } from "@sf/shared";

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  result?: { ok: boolean; summary: string };
}

export type Item =
  | { kind: "user"; key: string; text: string; attachments: string[] }
  | { kind: "assistant"; key: string; id: string; text: string }
  | { kind: "tools"; key: string; calls: ToolCall[] }
  | { kind: "question"; key: string; id: string; questions: Question[]; answers?: Record<string, string>; closed?: string }
  | { kind: "approval"; key: string; id: string; action: string; target: string; detail: string; decision?: { allow: boolean; by: "user" | "timeout" | "stopped" } }
  | { kind: "file"; key: string; id: string; name: string; mime: string; size: number; note?: string }
  | { kind: "notice"; key: string; tone: "error" | "info"; text: string };

export interface FileRef {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "upload" | "output";
  note?: string;
}

/** Everything the session screen shows, derived only from the event stream. */
export interface SessionView {
  lastSeq: number;
  items: Item[];
  status: SessionStatus;
  title: string | null;
  tasks: Task[];
  files: FileRef[];
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}

export const emptyView = (): SessionView => ({
  lastSeq: 0,
  items: [],
  status: "idle",
  title: null,
  tasks: [],
  files: [],
  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
});

/** Questions still waiting for an answer. */
export const openQuestions = (v: SessionView) =>
  v.items.filter((i): i is Extract<Item, { kind: "question" }> => i.kind === "question" && !i.answers && !i.closed);

/** The step the agent is on, in its own words ("Building the chart"), if it keeps a plan. */
export const currentStep = (v: SessionView) => {
  const t = v.tasks.find((x) => x.status === "in_progress");
  return t ? (t.activeForm ?? t.subject) : null;
};

/** Approvals still waiting for a decision. */
export const openApprovals = (v: SessionView) =>
  v.items.filter((i): i is Extract<Item, { kind: "approval" }> => i.kind === "approval" && !i.decision);

/** The agent's checklist tools: shown in the Plan panel, not the work log. */
const CHECKLIST_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);

/**
 * Folds one event into the view. Pure: returns a new view, or the same one if the event was
 * already applied (seq at or below lastSeq), which makes replays after a reconnect safe.
 */
export function applyEvent(v: SessionView, env: Envelope): SessionView {
  if (env.seq <= v.lastSeq) return v;
  const e = env.event;
  const key = `e${env.seq}`;
  const next: SessionView = { ...v, lastSeq: env.seq };
  const items = v.items;
  const last = items.at(-1);

  switch (e.type) {
    case "user_message":
      next.items = [...items, { kind: "user", key, text: e.text, attachments: e.attachments }];
      break;
    case "assistant_text":
      if (last?.kind === "assistant" && last.id === e.id) {
        next.items = [...items.slice(0, -1), { ...last, text: last.text + e.delta }];
      } else {
        next.items = [...items, { kind: "assistant", key, id: e.id, text: e.delta }];
      }
      break;
    case "tool_call": {
      const call: ToolCall = { id: e.id, name: e.name, input: e.input };
      // Shown elsewhere: questions by their card, the checklist in the Plan panel.
      if (e.name === "AskUserQuestion" || CHECKLIST_TOOLS.has(e.name)) break;
      next.items = last?.kind === "tools" ? [...items.slice(0, -1), { ...last, calls: [...last.calls, call] }] : [...items, { kind: "tools", key, calls: [call] }];
      break;
    }
    case "tool_result":
      next.items = withToolResult(items, e);
      break;
    case "question":
      next.items = [...items, { kind: "question", key, id: e.id, questions: e.questions }];
      break;
    case "question_answered":
      next.items = items.map((i) => (i.kind === "question" && i.id === e.id ? { ...i, answers: e.answers } : i));
      break;
    case "question_closed":
      next.items = items.map((i) => (i.kind === "question" && i.id === e.id ? { ...i, closed: e.reason } : i));
      break;
    case "approval_request":
      next.items = [...items, { kind: "approval", key, id: e.id, action: e.action, target: e.target, detail: e.detail }];
      break;
    case "approval_decided":
      next.items = items.map((i) => (i.kind === "approval" && i.id === e.id ? { ...i, decision: { allow: e.allow, by: e.by } } : i));
      break;
    case "file":
      // Uploads show as chips on the message they came with; deliveries get a card in the log.
      if (e.kind === "output") next.items = [...items, { kind: "file", key, id: e.id, name: e.name, mime: e.mime, size: e.size, note: e.note }];
      next.files = [...v.files, { id: e.id, name: e.name, mime: e.mime, size: e.size, kind: e.kind, note: e.note }];
      break;
    case "task_update":
      next.tasks = e.tasks;
      break;
    case "status":
      next.status = e.state;
      if (e.state === "error") next.items = [...items, { kind: "notice", key, tone: "error", text: e.error ?? "The agent stopped because of an error." }];
      if (e.state === "idle" && v.status !== "idle") next.items = [...items, { kind: "notice", key, tone: "info", text: "Stopped." }];
      if (e.state === "interrupted") next.items = [...items, { kind: "notice", key, tone: "info", text: "Interrupted: the server restarted while this task was running." }];
      break;
    case "usage":
      next.usage = {
        inputTokens: v.usage.inputTokens + e.inputTokens,
        outputTokens: v.usage.outputTokens + e.outputTokens,
        costUsd: v.usage.costUsd + (e.costUsd ?? 0),
      };
      break;
    case "session_updated":
      next.title = e.title;
      break;
  }
  return next;
}

function withToolResult(items: Item[], e: AgentEventOf<"tool_result">): Item[] {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind !== "tools") continue;
    const idx = it.calls.findIndex((c) => c.id === e.id);
    if (idx < 0) continue;
    const calls = it.calls.slice();
    calls[idx] = { ...calls[idx]!, result: { ok: e.ok, summary: e.summary } };
    const copy = items.slice();
    copy[i] = { ...it, calls };
    return copy;
  }
  return items;
}
