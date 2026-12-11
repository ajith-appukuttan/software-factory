import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";

/** Longest tool output kept in an event; the full output stays in the workspace. */
export const SUMMARY_MAX = 2000;

/**
 * Maps one SDK message to zero or more AgentEvents.
 * This file and runtime.ts are the only places that know the SDK's message shapes.
 */
export function* toEvents(msg: SDKMessage): Generator<AgentEvent> {
  switch (msg.type) {
    case "assistant": {
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text) {
          yield { type: "assistant_text", id: msg.uuid, delta: block.text };
        } else if (block.type === "tool_use") {
          yield { type: "tool_call", id: block.id, name: block.name, input: block.input };
        }
      }
      return;
    }
    case "user": {
      const content = msg.message.content;
      if (typeof content === "string") return;
      for (const block of content) {
        if (block.type === "tool_result") {
          yield {
            type: "tool_result",
            id: block.tool_use_id,
            ok: !block.is_error,
            summary: summarise(block.content),
          };
        }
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
      return; // system, partial, progress and other messages are not shown yet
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
