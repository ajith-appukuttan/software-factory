import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";

/** Longest tool output kept in an event; the full output stays in the workspace. */
export const SUMMARY_MAX = 2000;

/** What toEvents remembers across messages: which background tasks are subagents, by task id → Agent call id. */
export interface EventContext {
  subagents: Map<string, string>;
}
export const newEventContext = (): EventContext => ({ subagents: new Map() });

/**
 * Maps one SDK message to zero or more AgentEvents.
 * This file and runtime.ts are the only places that know the SDK's message shapes.
 *
 * Subagents: their messages carry parent_tool_use_id (the main agent's Agent call). Their tool calls and
 * results keep it as parentId; their own text is left out (the report comes back as the Agent call's
 * result, and in subagent_done).
 */
export function* toEvents(msg: SDKMessage, ctx: EventContext = newEventContext()): Generator<AgentEvent> {
  switch (msg.type) {
    case "assistant": {
      const parentId = msg.parent_tool_use_id ?? undefined;
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text && !parentId) {
          yield { type: "assistant_text", id: msg.uuid, delta: block.text };
        } else if (block.type === "tool_use") {
          yield { type: "tool_call", id: block.id, name: block.name, input: block.input, ...(parentId ? { parentId } : {}) };
        }
      }
      return;
    }
    case "user": {
      const content = msg.message.content;
      if (typeof content === "string") return;
      const parentId = msg.parent_tool_use_id ?? undefined;
      for (const block of content) {
        if (block.type === "tool_result") {
          yield {
            type: "tool_result",
            id: block.tool_use_id,
            ok: !block.is_error,
            summary: summarise(block.content),
            ...(parentId ? { parentId } : {}),
          };
        }
      }
      return;
    }
    case "system": {
      if (msg.subtype === "task_started" && msg.task_type === "local_agent" && msg.tool_use_id) {
        ctx.subagents.set(msg.task_id, msg.tool_use_id);
        yield { type: "subagent_start", id: msg.tool_use_id, name: msg.subagent_type ?? "helper", description: msg.description };
      } else if (msg.subtype === "task_notification") {
        const id = ctx.subagents.get(msg.task_id) ?? undefined;
        if (!id) return; // a shell task, not a subagent
        ctx.subagents.delete(msg.task_id);
        yield { type: "subagent_done", id, status: msg.status, ...(msg.summary ? { summary: summarise(msg.summary) } : {}) };
      }
      return;
    }
    case "result": {
      yield {
        type: "usage",
        inputTokens: msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0),
        outputTokens: msg.usage.output_tokens,
        costUsd: msg.total_cost_usd,
      };
      if (msg.subtype !== "success" || msg.is_error) {
        yield { type: "status", state: "error", error: describeResultError(msg.subtype) };
      }
      return;
    }
    default:
      return; // partial, progress and other messages are not shown
  }
}

export function summarise(content: unknown, max = SUMMARY_MAX): string {
  let s: string;
  if (typeof content === "string") s = content;
  else if (Array.isArray(content)) {
    s = content
      .map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : `[${(c as { type?: string })?.type ?? "item"}]`))
      .join("\n");
  } else if (content == null) s = "";
  else s = JSON.stringify(content);
  return s.length > max ? `${s.slice(0, max)}… (${s.length - max} more chars)` : s;
}

function describeResultError(subtype: string): string {
  switch (subtype) {
    case "error_max_turns":
      return "The agent stopped after reaching its turn limit.";
    case "error_max_budget_usd":
      return "The agent stopped after reaching its spending limit.";
    case "error_during_execution":
      return "The agent hit an error while working.";
    default:
      return `The agent stopped: ${subtype}.`;
  }
}
