import { query, type CanUseTool, type McpServerConfig, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";
import type { SkillSet } from "./skills";
import { buildSystemPrompt } from "./systemPrompt";
import { TaskTracker } from "./tasks";
import { toEvents } from "./toEvents";

export type { CanUseTool };

/** Built-in tools the agent may use. Every call still goes through canUseTool. */
export const AGENT_TOOLS = ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "AskUserQuestion", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"];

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
  /** Extra tools, as SDK MCP servers (e.g. the runner's send_file). Named mcp__<server>__<tool>. */
  mcpServers?: Record<string, McpServerConfig>;
  /**
   * Skills the agent may load (from loadSkills). They reach the SDK as a local plugin; only their names
   * and descriptions are in the context until the agent loads one with the Skill tool. Scripts find
   * the folder through $SF_SKILLS.
   */
  skills?: SkillSet;
  /** True when web tools are among the MCP tools: adds the web rules (sources, untrusted pages) to the prompt. */
  web?: boolean;
  /** The person's apps, for the prompt (connectorsPrompt). Their tools come in through mcpServers. */
  connectorsPrompt?: string;
  /** Follows the agent's checklist. Pass the same one to every turn of a session. */
  tasks?: TaskTracker;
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
  const tasks = opts.tasks ?? new TaskTracker();

  const skills = opts.skills?.skills.length ? opts.skills : undefined;

  try {
    const run = (opts.queryFn ?? query)({
      prompt: opts.prompt,
      options: {
        cwd: opts.cwd,
        model: opts.model ?? (process.env.MODEL_MAIN || undefined),
        systemPrompt: buildSystemPrompt({ workspace: opts.workspaceLabel ?? opts.cwd, skills: skills?.skills.map((s) => s.id), web: opts.web, connectors: opts.connectorsPrompt }),
        tools: skills ? [...AGENT_TOOLS, "Skill"] : AGENT_TOOLS,
        ...(skills && {
          plugins: [{ type: "local" as const, path: skills.root }],
          // Only ours: without a list the SDK also offers its own built-in skills.
          skills: skills.skills.map((s) => s.id),
          env: { ...process.env, SF_SKILLS: skills.root },
        }),
        mcpServers: opts.mcpServers,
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
        const changed =
          ev.type === "tool_call" ? tasks.onToolCall(ev.id, ev.name, ev.input)
          : ev.type === "tool_result" ? tasks.onToolResult(ev.id, ev.ok, ev.summary)
          : null;
        if (changed) yield { type: "task_update", tasks: changed };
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
