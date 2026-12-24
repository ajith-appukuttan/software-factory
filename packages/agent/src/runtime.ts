import { query, type CanUseTool, type HookCallback, type McpServerConfig, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@sf/shared";
import type { SkillSet } from "./skills";
import { buildSystemPrompt } from "./systemPrompt";
import { TaskTracker } from "./tasks";
import { SCHEDULING_PROMPT, timePrompt, UNATTENDED_PROMPT } from "./schedule";
import { AGENT_TOOL, DEFAULT_TOKEN_BUDGET, SubagentSlots, subagentDefinitions, subagentLabel, subagentPrompt } from "./subagents";
import { newEventContext, toEvents } from "./toEvents";

export type { CanUseTool };

/** Read from canUseTool's options: which subagent made the call ("Researcher: Acme pricing"), if one did. */
export const subagentOf = (options: unknown): string | undefined => (options as { subagent?: string } | undefined)?.subagent;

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
  /** Stage 15: a schedule started this run. Nobody can answer questions, so AskUserQuestion isn't offered. */
  unattended?: boolean;
  /** Stage 15: schedule_create is on offer (the runner adds the tool); adds guidance for it. */
  scheduling?: boolean;
  /** The person's IANA time zone. */
  timezone?: string;
  /** The person's apps, for the prompt (connectorsPrompt). Their tools come in through mcpServers. */
  connectorsPrompt?: string;
  /**
   * Subagents (Stage 14): the main agent may start researchers, workers and reviewers with the Agent tool.
   * fastModel runs researchers and workers; tokenBudget stops any one subagent that goes over it.
   */
  subagents?: { fastModel?: string; tokenBudget?: number; maxRunning?: number };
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
  const sub = opts.subagents;
  const slots = new SubagentSlots(sub?.maxRunning);
  const budget = sub?.tokenBudget ?? DEFAULT_TOKEN_BUDGET;
  const ctx = newEventContext();
  /** Subagent task id → its label, for approval cards; and the ones stopped for going over budget. */
  const labels = new Map<string, string>();
  const overBudget = new Set<string>();
  /** Tokens each subagent has used (by its Agent call id): every model response it got, counted once. */
  const spent = new Map<string, Map<string, number>>();
  const acquire: HookCallback = async (input, toolUseID, { signal }) => {
    if (toolUseID) await slots.acquire(toolUseID, AbortSignal.any([signal, abortController.signal]));
    return {};
  };
  const release: HookCallback = async (input, toolUseID) => {
    if (toolUseID) slots.release(toolUseID);
    return {};
  };
  const canUseTool: CanUseTool = (tool, input, o) =>
    opts.canUseTool(tool, input, o.agentID && labels.has(o.agentID) ? ({ ...o, subagent: labels.get(o.agentID) } as typeof o) : o);

  try {
    const run = (opts.queryFn ?? query)({
      prompt: opts.prompt,
      options: {
        cwd: opts.cwd,
        model: opts.model ?? (process.env.MODEL_MAIN || undefined),
        systemPrompt:
          buildSystemPrompt({ workspace: opts.workspaceLabel ?? opts.cwd, skills: skills?.skills.map((s) => s.id), web: opts.web, connectors: opts.connectorsPrompt }) +
          (sub ? `\n${subagentPrompt({ web: !!opts.web })}` : "") +
          timePrompt(opts.timezone) +
          (opts.scheduling && !opts.unattended ? SCHEDULING_PROMPT : "") +
          (opts.unattended ? UNATTENDED_PROMPT : ""),
        tools: [...AGENT_TOOLS.filter((t) => !(opts.unattended && t === "AskUserQuestion")), ...(skills ? ["Skill"] : []), ...(sub ? [AGENT_TOOL] : [])],
        ...(skills && {
          plugins: [{ type: "local" as const, path: skills.root }],
          // Only ours: without a list the SDK also offers its own built-in skills.
          skills: skills.skills.map((s) => s.id),
        }),
        // Nothing runs in the background: subagents and commands finish before the turn does, so the agent
        // reads their results and a stopped run leaves nothing behind.
        env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", ...(skills && { SF_SKILLS: skills.root }) },
        ...(sub && {
          agents: subagentDefinitions({ web: !!opts.web, skills: skills?.skills.map((s) => s.id), fastModel: sub.fastModel }),
          // At most MAX_RUNNING at once: a further Agent call waits here for a slot.
          hooks: {
            PreToolUse: [{ matcher: AGENT_TOOL, timeout: 86_400, hooks: [acquire] }],
            PostToolUse: [{ matcher: AGENT_TOOL, hooks: [release] }],
            PostToolUseFailure: [{ matcher: AGENT_TOOL, hooks: [release] }],
          },
        }),
        mcpServers: opts.mcpServers,
        canUseTool,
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
      if (sub && msg.type === "system" && msg.subtype === "task_started" && msg.task_type === "local_agent") {
        labels.set(msg.task_id, subagentLabel(msg.subagent_type, msg.description));
      }
      // Over budget: stop that subagent; the main agent gets what it had and carries on.
      if (sub && msg.type === "assistant" && msg.parent_tool_use_id) {
        const u = msg.message.usage;
        const perResponse = spent.get(msg.parent_tool_use_id) ?? new Map<string, number>();
        spent.set(msg.parent_tool_use_id, perResponse);
        // A response can arrive as several messages with the same id; its last usage is the full one.
        const n = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.output_tokens ?? 0);
        perResponse.set(msg.message.id, Math.max(perResponse.get(msg.message.id) ?? 0, n));
        const total = [...perResponse.values()].reduce((a, b) => a + b, 0);
        const taskId = [...ctx.subagents].find(([, call]) => call === msg.parent_tool_use_id)?.[0];
        if (taskId && total > budget && !overBudget.has(taskId)) {
          overBudget.add(taskId);
          await (run as { stopTask?: (id: string) => Promise<void> }).stopTask?.(taskId).catch(() => undefined);
        }
      }
      const endedTask = msg.type === "system" && msg.subtype === "task_notification" ? msg.task_id : undefined;
      for (let ev of toEvents(msg, ctx)) {
        if (ev.type === "status" && ev.state === "error") failed = true;
        if (ev.type === "subagent_done" && endedTask && overBudget.delete(endedTask)) {
          ev = { ...ev, status: "stopped", reason: `It went over its budget of ${budget.toLocaleString("en-US")} tokens.` };
        }
        if (ev.type === "tool_result" && !ev.parentId) slots.release(ev.id); // also covers a call that failed before its hook
        yield ev;
        if ("parentId" in ev && ev.parentId) continue; // a subagent's steps aren't the main plan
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
  } finally {
    slots.abort();
  }
}
