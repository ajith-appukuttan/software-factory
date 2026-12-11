import { query, type CanUseTool, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";
import { buildSystemPrompt } from "./systemPrompt";
import { toEvents } from "./toEvents";

export type { CanUseTool };

/** Built-in tools the agent may use. Every call still goes through canUseTool. */
export const AGENT_TOOLS = ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "AskUserQuestion"];

export interface RunAgentOptions {
  prompt: string;
  /** Folder the agent works in (the sandbox's /workspace from Stage 03). */
  cwd: string;
  /** Permission check for every tool call. Stage 06 plugs the permission engine in here. */
  canUseTool: CanUseTool;
  /** How the system prompt should name the working folder. */
  workspaceLabel?: string;
  /** SDK session id to continue an earlier conversation. */
  resume?: string;
  model?: string;
  maxTurns?: number;
  signal?: AbortSignal;
  /** Called once with the SDK's session id, so a later run can resume it. */
  onSession?: (sdkSessionId: string) => void;
  /** Swappable for tests. */
  queryFn?: (params: Parameters<typeof query>[0]) => AsyncIterable<SDKMessage>;
}

/** Runs the agent loop and yields AgentEvents. The only place that calls the SDK. */
export async function* runAgent(opts: RunAgentOptions): AsyncGenerator<AgentEvent> {
  const abortController = new AbortController();
  opts.signal?.addEventListener("abort", () => abortController.abort(), { once: true });

  yield { type: "status", state: "running" };
  let failed = false;
  let sessionReported = false;

  try {
    const run = (opts.queryFn ?? query)({
      prompt: opts.prompt,
      options: {
        cwd: opts.cwd,
        model: opts.model ?? (process.env.MODEL_MAIN || undefined),
        systemPrompt: buildSystemPrompt({ workspace: opts.workspaceLabel ?? opts.cwd }),
        tools: AGENT_TOOLS,
        canUseTool: opts.canUseTool,
        resume: opts.resume,
        maxTurns: opts.maxTurns ?? 100,
        settingSources: [], // don't load the developer's own Claude settings
        abortController,
      },
    });

    for await (const msg of run) {
      if (!sessionReported && "session_id" in msg && typeof msg.session_id === "string") {
        sessionReported = true;
        opts.onSession?.(msg.session_id);
      }
      for (const ev of toEvents(msg)) {
        if (ev.type === "status" && ev.state === "error") failed = true;
        yield ev;
      }
    }
    if (!failed) yield { type: "status", state: abortController.signal.aborted ? "idle" : "done" };
  } catch (err) {
    if (abortController.signal.aborted) {
      yield { type: "status", state: "idle" };
    } else {
      yield { type: "status", state: "error", error: err instanceof Error ? err.message : String(err) };
    }
  }
}
