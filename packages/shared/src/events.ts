import { z } from "zod";

/**
 * Everything the UI shows is built from an ordered stream of these events, one stream per
 * session. See docs/ARCHITECTURE.md §4. Some types are filled in by later stages
 * (approvals: 06, tasks: 07, files: 08, subagents: 14) but defined here so the UI can rely on them.
 */

export const Question = z.object({
  question: z.string(),
  header: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional(), preview: z.string().optional() })),
  multiSelect: z.boolean().default(false),
});
export type Question = z.infer<typeof Question>;

export const Task = z.object({
  id: z.string(),
  subject: z.string(),
  description: z.string().optional(),
  activeForm: z.string().optional(),
  status: z.enum(["pending", "in_progress", "completed"]),
});
export type Task = z.infer<typeof Task>;

export const SessionStatus = z.enum(["idle", "running", "waiting", "done", "error", "interrupted"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const AgentEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user_message"), id: z.string(), text: z.string(), attachments: z.array(z.string()).default([]) }),
  /** Streamed: deltas with the same id belong to one assistant message. */
  z.object({ type: z.literal("assistant_text"), id: z.string(), delta: z.string() }),
  /** parentId: the main agent's Agent call when a subagent made this call (Stage 14). */
  z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), input: z.unknown(), parentId: z.string().optional() }),
  z.object({ type: z.literal("tool_result"), id: z.string(), ok: z.boolean(), summary: z.string(), parentId: z.string().optional() }),
  /** A subagent began work (it may have waited for a free slot since its Agent call). id: that call's id. */
  z.object({ type: z.literal("subagent_start"), id: z.string(), name: z.string(), description: z.string() }),
  /** A subagent finished, failed, or was stopped (the run stopped, or it went over its budget). */
  z.object({
    type: z.literal("subagent_done"),
    id: z.string(),
    status: z.enum(["completed", "failed", "stopped"]),
    summary: z.string().optional(),
    reason: z.string().optional(),
  }),
  z.object({ type: z.literal("status"), state: SessionStatus, error: z.string().optional() }),
  z.object({ type: z.literal("usage"), inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().optional() }),
  z.object({ type: z.literal("question"), id: z.string(), questions: z.array(Question) }),
  z.object({ type: z.literal("question_answered"), id: z.string(), answers: z.record(z.string(), z.string()) }),
  /** The agent handed the browser to the person (Stage 13): they act in the live view, then click Done. */
  z.object({ type: z.literal("browser_handoff"), reason: z.string() }),
  /** Control went back to the agent (the person clicked Done, or the run stopped). */
  z.object({ type: z.literal("browser_handoff_ended"), by: z.enum(["user", "stopped"]) }),
  /** The agent asks the person to connect (or reconnect) one of their apps. */
  z.object({ type: z.literal("connector_suggestion"), connector: z.string(), name: z.string(), reason: z.string(), reconnect: z.boolean() }),
  /** The question can no longer be answered: the run stopped, ended or was interrupted first. */
  z.object({ type: z.literal("question_closed"), id: z.string(), reason: z.string() }),
  /** by: which subagent asked ("Researcher: Acme pricing"), when it wasn't the main agent. */
  z.object({ type: z.literal("approval_request"), id: z.string(), action: z.string(), target: z.string(), detail: z.string(), by: z.string().optional() }),
  z.object({ type: z.literal("approval_decided"), id: z.string(), allow: z.boolean(), by: z.enum(["user", "timeout", "stopped"]) }),
  z.object({ type: z.literal("task_update"), tasks: z.array(Task) }),
  /** A file the person uploaded, or one the agent delivered. */
  z.object({
    type: z.literal("file"),
    id: z.string(),
    name: z.string(),
    mime: z.string(),
    size: z.number(),
    kind: z.enum(["upload", "output"]),
    note: z.string().optional(),
  }),
  z.object({ type: z.literal("session_updated"), title: z.string() }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;
export type AgentEventOf<T extends AgentEvent["type"]> = Extract<AgentEvent, { type: T }>;

/** An event as stored and sent to clients: numbered per session from 1, with no gaps. */
export const Envelope = z.object({
  sessionId: z.string(),
  seq: z.number().int().positive(),
  at: z.string(),
  event: AgentEvent,
});
export type Envelope = z.infer<typeof Envelope>;
