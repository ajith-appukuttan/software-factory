import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { runAgent, TaskTracker, type CanUseTool, type RunAgentOptions, type SkillSet } from "@sf/agent";
import { HostMsg, encodeLine, readLines, type AgentEvent, type RunConfig, type RunnerMsg } from "@sf/shared";
import { runnerTools } from "./tools/sendFile";

export const RUNNER_VERSION = "0.1.0";

type PermissionResult = Awaited<ReturnType<CanUseTool>>;

export interface RunnerOptions {
  input: AsyncIterable<string | Uint8Array>;
  output: Writable;
  /** Working folder inside the sandbox. */
  cwd?: string;
  /** Skills the agent may load (see loadSkills); none if absent. */
  skills?: SkillSet;
  /** Swappable for tests. */
  agent?: (opts: RunAgentOptions) => AsyncIterable<AgentEvent>;
  log?: (msg: string) => void;
}

/**
 * The agent runner. Reads HostMsgs, runs the agent, writes RunnerMsgs.
 *
 * - Every permission check is sent to the host; the runner never decides by itself.
 * - Runs one turn at a time. Follow-up messages queue and continue the same conversation.
 * - Returns when input closes (after stopping any run in progress).
 */
export async function runRunner(opts: RunnerOptions): Promise<void> {
  const cwd = opts.cwd ?? "/workspace";
  const agent = opts.agent ?? runAgent;
  const log = opts.log ?? ((m: string) => process.stderr.write(`[runner] ${m}\n`));
  const send = (msg: RunnerMsg) => opts.output.write(encodeLine(msg));

  const pending = new Map<string, (r: PermissionResult) => void>();
  const queue: string[] = [];
  let config: RunConfig = {};
  // One checklist per sandbox, so the plan carries across follow-up turns.
  const tasks = new TaskTracker();
  const tools = runnerTools({ workspace: cwd, onFileReady: (p, note) => send({ t: "file_ready", path: p, ...(note ? { note } : {}) }) });
  let sdkSession: string | undefined;
  // In an object so TypeScript doesn't narrow it away: the run's own closure clears it.
  const state: { current: { abort: AbortController; done: Promise<void> } | null } = { current: null };

  const canUseTool: CanUseTool = (tool, input) =>
    new Promise<PermissionResult>((resolve) => {
      const reqId = randomUUID();
      pending.set(reqId, resolve);
      send({ t: "permission_request", reqId, tool, input });
    });

  const denyAllPending = (message: string) => {
    for (const resolve of pending.values()) resolve({ behavior: "deny", message });
    pending.clear();
  };

  function startRun(prompt: string) {
    const abort = new AbortController();
    const done = (async () => {
      let errorMsg: string | undefined;
      try {
        for await (const ev of agent({
          prompt,
          cwd,
          canUseTool,
          resume: sdkSession,
          model: config.model,
          maxTurns: config.maxTurns,
          workspaceLabel: config.workspaceLabel ?? cwd,
          signal: abort.signal,
          tasks,
          mcpServers: { sf: tools },
          skills: opts.skills,
          onSession: (id) => {
            if (id !== sdkSession) {
              sdkSession = id;
              send({ t: "sdk_session", sdkSessionId: id });
            }
          },
        })) {
          if (ev.type === "status" && ev.state === "error") errorMsg = ev.error ?? "agent error";
          send({ t: "event", event: ev });
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
      }
      const reason = abort.signal.aborted ? "stopped" : errorMsg ? "error" : "done";
      send({ t: "exit", reason, ...(reason === "error" ? { error: errorMsg } : {}) });
      state.current = null;
      const next = queue.shift();
      if (next !== undefined && !abort.signal.aborted) startRun(next);
    })();
    state.current = { abort, done };
  }

  send({ t: "ready", version: RUNNER_VERSION });

  try {
    for await (const line of readLines(opts.input)) {
      let msg: HostMsg;
      try {
        msg = HostMsg.parse(JSON.parse(line));
      } catch (err) {
        log(`ignoring bad message: ${err instanceof Error ? err.message : err}`);
        continue;
      }
      switch (msg.t) {
        case "start":
          if (state.current) {
            log("start received while running; queued as a follow-up");
            queue.push(msg.prompt);
            break;
          }
          config = msg.config;
          if (msg.resume) sdkSession = msg.resume;
          startRun(msg.prompt);
          break;
        case "message":
          if (state.current) queue.push(msg.text);
          else startRun(msg.text);
          break;
        case "permission_result": {
          const resolve = pending.get(msg.reqId);
          if (!resolve) {
            log(`unknown permission reqId ${msg.reqId}`);
            break;
          }
          pending.delete(msg.reqId);
          resolve(
            msg.allow
              ? { behavior: "allow", updatedInput: msg.updatedInput }
              : { behavior: "deny", message: msg.message ?? "The user declined this action." },
          );
          break;
        }
        case "stop":
          queue.length = 0;
          denyAllPending("The run was stopped.");
          state.current?.abort.abort();
          break;
      }
    }
  } finally {
    // Input closed: the host went away. Stop whatever is running and finish cleanly.
    queue.length = 0;
    denyAllPending("The host disconnected.");
    const running = state.current;
    if (running) {
      running.abort.abort();
      await running.done;
    }
  }
}
