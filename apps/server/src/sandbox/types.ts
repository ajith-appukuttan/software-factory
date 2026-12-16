import type { RunnerConnection } from "./connection";

export interface StartOptions {
  /** URL of the model relay, as seen from inside the sandbox. */
  relayUrl: string;
  /** Per-session relay token; stands in for the API key inside the sandbox. */
  relayToken: string;
  /** The browser's egress proxy, as seen from inside the sandbox (Stage 13). The relay token is its password. */
  browserProxy?: string;
  /** Extra environment for the runner (never secrets). */
  env?: Record<string, string>;
}

export interface Sandbox {
  readonly sessionId: string;
  readonly conn: RunnerConnection;
  /** The workspace folder as the agent sees it (used by the permission policy). */
  readonly workspacePath: string;
  /** Copies the contents of a local folder into the workspace (dest is relative to /workspace). */
  putFiles(localDir: string, dest: string): Promise<void>;
  /** Copies a workspace folder (relative to /workspace) into a local folder. */
  getFiles(src: string, localDir: string): Promise<void>;
  /**
   * Copies one delivered file (relative to /workspace, under outputs/) to a local path.
   * Refuses anything that isn't a regular file inside outputs/, whatever the runner said.
   */
  getFile(rel: string, localPath: string): Promise<void>;
  /** Stops the runner and its container. Workspace files are kept. */
  stop(): Promise<void>;
}

export interface SandboxDriver {
  readonly kind: "process" | "docker";
  start(sessionId: string, opts: StartOptions): Promise<Sandbox>;
  /** Deletes a session's workspace for good. */
  destroy(sessionId: string): Promise<void>;
  /** Removes sandboxes left running by an earlier server process (workspaces are kept). Returns their session ids. */
  removeStale?(): Promise<string[]>;
}

/**
 * Where the agent SDK keeps its own state (conversation transcripts), relative to the workspace.
 * It lives on the workspace volume so a conversation can be resumed in a new sandbox, after an
 * idle stop or a server restart. The SDK reads it from CLAUDE_CONFIG_DIR.
 */
export const AGENT_STATE_DIR = ".agent";

/** A delivered file's path must be a plain relative path under outputs/. */
export function assertOutputPath(rel: string) {
  const norm = rel.split("\\").join("/");
  if (!/^outputs\/[^\0]+$/.test(norm) || norm.split("/").some((p) => p === ".." || p === "")) throw new Error(`not a deliverable path: ${rel}`);
}

/** Session ids become container and volume names, so keep them to a safe alphabet. */
export function assertSafeId(id: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error(`unsafe session id: ${id}`);
}
