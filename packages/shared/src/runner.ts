import { z } from "zod";
import { AgentEvent } from "./events";

/**
 * Protocol between the API server (host) and the agent runner inside a sandbox.
 * Newline-delimited JSON over the runner's stdin/stdout. See docs/ARCHITECTURE.md §3.2.
 */

/** A tool of one of the person's connected apps, as the agent sees it (schema from the app's MCP server). */
export const ConnectorTool = z.object({
  name: z.string(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z.object({ readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional(), title: z.string().optional() }).optional(),
});

export const RunConfig = z.object({
  model: z.string().optional(),
  maxTurns: z.number().int().positive().optional(),
  /** How the system prompt names the working folder. Defaults to /workspace. */
  workspaceLabel: z.string().optional(),
  /** Tools the host runs on the agent's behalf (e.g. web_search, web_fetch). The runner offers only these. */
  hostTools: z.array(z.string()).optional(),
  /** The person's connected apps and their tools. Calls go to the host (host_tool "mcp"); the runner never sees a token. */
  connectors: z.array(z.object({ server: z.string(), name: z.string(), tools: z.array(ConnectorTool) })).optional(),
  /** Apps the agent may ask the person to connect (or reconnect), via suggest_connector. */
  suggestable: z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), reconnect: z.boolean().optional() })).optional(),
});
export type RunConfig = z.infer<typeof RunConfig>;

export const HostMsg = z.discriminatedUnion("t", [
  z.object({ t: z.literal("start"), prompt: z.string().min(1), resume: z.string().optional(), config: RunConfig.default({}) }),
  /** A follow-up user message. Runs after the current turn, continuing the same conversation. */
  z.object({ t: z.literal("message"), text: z.string().min(1), /** Replaces the run config if this message starts a new run. */ config: RunConfig.optional() }),
  z.object({
    t: z.literal("permission_result"),
    reqId: z.string(),
    allow: z.boolean(),
    message: z.string().optional(),
    updatedInput: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ t: z.literal("stop") }),
  /** The answer to a host_tool request. content is the text the agent sees. */
  z.object({ t: z.literal("host_tool_result"), reqId: z.string(), ok: z.boolean(), content: z.string() }),
]);
export type HostMsg = z.infer<typeof HostMsg>;

export const RunnerMsg = z.discriminatedUnion("t", [
  z.object({ t: z.literal("ready"), version: z.string() }),
  z.object({ t: z.literal("event"), event: AgentEvent }),
  z.object({ t: z.literal("permission_request"), reqId: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()) }),
  z.object({ t: z.literal("sdk_session"), sdkSessionId: z.string() }),
  /** The agent delivered a file (send_file). path is relative to the workspace, under outputs/. */
  z.object({ t: z.literal("file_ready"), path: z.string(), note: z.string().optional() }),
  /** The agent called a tool the host runs (web_search, web_fetch): the sandbox has no internet. */
  z.object({ t: z.literal("host_tool"), reqId: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) }),
  /** The current run finished. The runner stays up for follow-up messages until stdin closes. */
  z.object({ t: z.literal("exit"), reason: z.enum(["done", "stopped", "error"]), error: z.string().optional() }),
]);
export type RunnerMsg = z.infer<typeof RunnerMsg>;

/** Encodes one message as an NDJSON line. */
export const encodeLine = (msg: HostMsg | RunnerMsg) => `${JSON.stringify(msg)}\n`;
