import { z } from "zod";

/**
 * Everything the UI shows is built from an ordered stream of these events.
 * See docs/ARCHITECTURE.md §4. Stage 01 needs the first four; later stages add the rest.
 */
export const AgentEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assistant_text"), id: z.string(), delta: z.string() }),
  z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), input: z.unknown() }),
  z.object({ type: z.literal("tool_result"), id: z.string(), ok: z.boolean(), summary: z.string() }),
  z.object({
    type: z.literal("status"),
    state: z.enum(["idle", "running", "waiting", "done", "error", "interrupted"]),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("usage"),
    inputTokens: z.number(),
    outputTokens: z.number(),
    costUsd: z.number().optional(),
  }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;

/** An event as stored and sent to clients: numbered per session, no gaps. */
export const Envelope = z.object({
  sessionId: z.string(),
  seq: z.number().int().positive(),
  at: z.string(),
  event: AgentEvent,
});
export type Envelope = z.infer<typeof Envelope>;
