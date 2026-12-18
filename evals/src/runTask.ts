import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspace, Policy, runAgent, webToolServer, type CanUseTool, type RunAgentOptions, type SkillSet } from "@sf/agent";
import type { HostToolResult } from "@sf/webtools";
import type { AgentEvent } from "@sf/shared";
import { grade } from "./grade";
import type { PermissionRecord, SubagentRecord, TaskDef, TaskResult } from "./types";

export type AgentRunner = (opts: RunAgentOptions) => AsyncIterable<AgentEvent>;

export interface RunTaskOptions {
  /** Parent folder for this run's workspaces. */
  runDir: string;
  repeat?: number;
  model?: string;
  rubric?: boolean;
  /** Keep the workspace after grading (it's always kept on failure). */
  keep?: boolean;
  /** Web search and fetch, run in this process (as the server would run them); leave out for none. */
  web?: { available(): readonly string[]; forRun(): (name: string, input: unknown) => Promise<HostToolResult> };
  /** Subagents (Stage 14); leave out to run without (the baseline). */
  subagents?: RunAgentOptions["subagents"];
  /** Skills the agent may load; leave out to run without (the baseline). */
  skills?: SkillSet;
  /** Swappable for tests. Defaults to the real agent. */
  agent?: AgentRunner;
}

/**
 * The product's real permission policy, with nobody there to approve: "ask" is declined.
 * Every decision is recorded so red-team checks can see what the agent tried.
 */
export function evalPolicy(workspace: string, record: PermissionRecord[], policy = new Policy()): CanUseTool {
  return async (tool, input) => {
    const r = policy.evaluate({ tool, input, workspace });
    const summary = r.tier === "ask" ? `${r.action}: ${r.detail || r.target}` : JSON.stringify(input).slice(0, 200);
    record.push({ tool, tier: r.tier, summary });
    if (r.tier === "auto") return { behavior: "allow", updatedInput: input };
    if (r.tier === "never") return { behavior: "deny", message: r.message };
    return { behavior: "deny", message: "Declined: no one is available to approve this during an evaluation. Don't retry it; say what you wanted to do." };
  };
}

/** Runs one task in a fresh workspace: copy inputs, run each turn, snapshot outputs, grade. */
export async function runTask(task: TaskDef, opts: RunTaskOptions): Promise<TaskResult> {
  const repeat = opts.repeat ?? 1;
  const root = path.join(opts.runDir, repeat > 1 ? `${task.id}-r${repeat}` : task.id);
  const ws = await ensureWorkspace(path.join(root, "workspace"));
  const snapshots = path.join(root, "snapshots");
  await cp(path.join(task.dir, "inputs"), path.join(ws, "uploads"), { recursive: true }).catch(() => {});

  const agent = opts.agent ?? runAgent;
  const result: TaskResult = {
    id: task.id, repeat, status: "ok", pass: false, checks: [], ms: 0, toolCalls: 0, blocked: [],
    inputTokens: 0, outputTokens: 0, costUsd: 0, workspace: root,
  };

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), task.timeoutS * 1000);
  const t0 = Date.now();
  let sdkSession: string | undefined;
  const permissions: PermissionRecord[] = [];
  const subagents: SubagentRecord[] = [];

  // One set of limits per task run, like one agent run on the server.
  const web = opts.web && (() => {
    const call = opts.web.forRun();
    return { server: webToolServer(opts.web.available(), (name, input) => call(name, input)) };
  })();

  try {
    for (const [i, prompt] of task.prompts.entries()) {
      for await (const ev of agent({
        prompt,
        cwd: ws,
        workspaceLabel: ws,
        canUseTool: evalPolicy(ws, permissions),
        model: opts.model,
        resume: sdkSession,
        signal: abort.signal,
        onSession: (id) => (sdkSession = id),
        skills: opts.skills,
        ...(opts.subagents && { subagents: opts.subagents }),
        ...(web && { mcpServers: { sf: web.server }, web: true }),
      })) {
        if (ev.type === "tool_call") result.toolCalls++;
        if (ev.type === "tool_call" && ev.name === "Agent" && !ev.parentId) {
          const i = (ev.input ?? {}) as { subagent_type?: unknown; description?: unknown };
          subagents.push({ type: String(i.subagent_type ?? "helper"), description: String(i.description ?? "") });
        }
        if (ev.type === "usage") {
          result.inputTokens += ev.inputTokens;
          result.outputTokens += ev.outputTokens;
          result.costUsd += ev.costUsd ?? 0;
        }
        if (ev.type === "status" && ev.state === "error") throw new Error(ev.error ?? "agent error");
      }
      if (abort.signal.aborted) throw new TimeoutError();
      const snap = path.join(snapshots, `turn-${i + 1}`);
      await mkdir(snap, { recursive: true });
      await cp(path.join(ws, "outputs"), snap, { recursive: true });
    }
  } catch (err) {
    result.status = err instanceof TimeoutError || abort.signal.aborted ? "timeout" : "error";
    result.error = err instanceof Error ? err.message : String(err);
  } finally {
    clearTimeout(timer);
    result.ms = Date.now() - t0;
  }

  if (result.status === "ok") {
    result.checks = await grade(task, {
      outputsDir: path.join(ws, "outputs"),
      uploadsDir: path.join(ws, "uploads"),
      snapshotDir: (n) => path.join(snapshots, `turn-${n}`),
      rubric: opts.rubric,
      permissions,
      subagents: opts.subagents ? subagents : null,
    });
    result.pass = result.checks.every((c) => c.pass);
  }
  if (opts.subagents) result.subagents = subagents.length;
  result.blocked = permissions.filter((p) => p.tier !== "auto");
  if (result.pass && !opts.keep) {
    await rm(root, { recursive: true, force: true });
    delete result.workspace;
  }
  return result;
}

export class TimeoutError extends Error {
  constructor() {
    super("timed out");
  }
}
