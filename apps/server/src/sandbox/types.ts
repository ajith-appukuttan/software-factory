import type { RunnerConnection } from "./connection";

export interface StartOptions {
  /** URL of the model relay, as seen from inside the sandbox. */
  relayUrl: string;
  /** Per-session relay token; stands in for the API key inside the sandbox. */
  relayToken: string;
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
  /** Stops the runner and its container. Workspace files are kept. */
  stop(): Promise<void>;
}

export interface SandboxDriver {
  readonly kind: "process" | "docker";
  start(sessionId: string, opts: StartOptions): Promise<Sandbox>;
  /** Deletes a session's workspace for good. */
  destroy(sessionId: string): Promise<void>;
}

/** Session ids become container and volume names, so keep them to a safe alphabet. */
export function assertSafeId(id: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error(`unsafe session id: ${id}`);
}
