import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { connectorServer, connectorsPrompt, runAgent, scheduleToolDef, subagentOf, suggestConnectorDef, TaskTracker, webToolDefs, type CanUseTool, type HostToolCall, type RunAgentOptions, type SkillSet } from "@sf/agent";
import { BrowserController } from "./tools/browser";
import { browserLaunchOptions, browserToolDef } from "./tools/browser/tool";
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
/** How long a host tool (a web fetch, say) may take before the agent is told it failed. */
const HOST_TOOL_TIMEOUT_MS = 120_000;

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
  // Host tools (web_search, web_fetch) run on the API server: a call goes out as host_tool and waits.
  const hostCalls = new Map<string, (r: { ok: boolean; content: string }) => void>();
  const callHost: HostToolCall = (name, input) =>
    new Promise((resolve) => {
      const reqId = randomUUID();
      hostCalls.set(reqId, resolve);
      send({ t: "host_tool", reqId, name, input });
      setTimeout(() => {
        if (hostCalls.delete(reqId)) resolve({ ok: false, content: `${name} got no answer from the host in time.` });
      }, HOST_TOOL_TIMEOUT_MS).unref();
    });
  const answerAllHostCalls = (content: string) => {
    for (const resolve of hostCalls.values()) resolve({ ok: false, content });
    hostCalls.clear();
  };
  // The browser (Stage 13): started on first use, kept across runs so tabs and sign-ins stay.
  let browser: BrowserController | undefined;
  let endHandoff: (() => void) | undefined;
  const getBrowser = () =>
    (browser ??= new BrowserController({
      workspace: cwd,
      ...browserLaunchOptions(process.env),
      checkStep: async (kind, details) => {
        const r = await canUseTool("mcp__sf__browser", { action: kind, ...details }, { signal: new AbortController().signal } as never);
        return r?.behavior === "allow" ? { allow: true } : { allow: false, message: r && "message" in r ? r.message : undefined };
      },
      onFrame: (f) => send({ t: "browser_frame", ...f }),
      onHandoff: (reason) =>
        new Promise<void>((resolve) => {
          endHandoff = () => {
            endHandoff = undefined;
            resolve();
          };
          send({ t: "browser_handoff", reason });
        }),
    }));

  /** The SDK MCP servers for a run: the runner's own tools (sf) and one per connected app. */
  const serversFor = (c: RunConfig): NonNullable<RunAgentOptions["mcpServers"]> => {
    const suggestable = c.suggestable ?? [];
    const sf = runnerTools({
      workspace: cwd,
      onFileReady: (p, note) => send({ t: "file_ready", path: p, ...(note ? { note } : {}) }),
      extra: [
        ...webToolDefs(c.hostTools ?? [], callHost),
        ...(suggestable.length ? [suggestConnectorDef(suggestable, (input) => callHost("suggest_connector", input))] : []),
        ...(c.browser ? [browserToolDef(getBrowser)] : []),
        // A scheduled run doesn't make more schedules.
        ...(c.scheduling && !c.unattended ? [scheduleToolDef((input) => callHost("schedule_create", input))] : []),
      ],
    });
    const apps = Object.fromEntries(
      (c.connectors ?? []).map((app) => [app.server, connectorServer(app, (server, tool, args) => callHost("mcp", { server, tool, args }))]),
    );
    return { sf, ...apps };
  };
  let sdkSession: string | undefined;
  // In an object so TypeScript doesn't narrow it away: the run's own closure clears it.
  const state: { current: { abort: AbortController; done: Promise<void> } | null } = { current: null };

  const canUseTool: CanUseTool = (tool, input, o) =>
    new Promise<PermissionResult>((resolve) => {
      const reqId = randomUUID();
      pending.set(reqId, resolve);
      const agent = subagentOf(o);
      send({ t: "permission_request", reqId, tool, input, ...(agent ? { agent } : {}) });
    });

  const denyAllPending = (message: string) => {
    for (const resolve of pending.values()) resolve({ behavior: "deny", message });
    pending.clear();
  };

  function startRun(prompt: string) {
    browser?.newRun();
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
          mcpServers: serversFor(config),
          web: (config.hostTools ?? []).some((t) => t.startsWith("web_")),
          connectorsPrompt: connectorsPrompt((config.connectors ?? []).map((c) => ({ id: c.server, name: c.name })), config.suggestable ?? []),
          skills: opts.skills,
          unattended: config.unattended,
          scheduling: config.scheduling,
          timezone: config.timezone,
          ...(config.subagents?.enabled === false ? {} : { subagents: { fastModel: config.subagents?.fastModel, tokenBudget: config.subagents?.tokenBudget } }),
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
          else {
            if (msg.config) config = msg.config; // a new run gets the latest apps and tools
            startRun(msg.text);
          }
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
        case "host_tool_result": {
          const resolve = hostCalls.get(msg.reqId);
          if (!resolve) {
            log(`unknown host tool reqId ${msg.reqId}`);
            break;
          }
          hostCalls.delete(msg.reqId);
          resolve({ ok: msg.ok, content: msg.content });
          break;
        }
        case "browser_input":
          if (browser) void browser.input(msg.input).catch((err) => log(`browser input failed: ${err instanceof Error ? err.message : err}`));
          break;
        case "browser_handoff_done":
          endHandoff?.();
          break;
        case "stop":
          endHandoff?.();
          queue.length = 0;
          denyAllPending("The run was stopped.");
          answerAllHostCalls("The run was stopped.");
          state.current?.abort.abort();
          break;
      }
    }
  } finally {
    // Input closed: the host went away. Stop whatever is running and finish cleanly.
    queue.length = 0;
    denyAllPending("The host disconnected.");
    endHandoff?.();
    const running = state.current;
    if (running) {
      running.abort.abort();
      await running.done;
    }
    await browser?.close();
  }
}
