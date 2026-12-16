import { spawn } from "node:child_process";
import { copyFile, cp, lstat, mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RunnerConnection } from "./connection";
import { AGENT_STATE_DIR, assertOutputPath, assertSafeId, type Sandbox, type SandboxDriver, type StartOptions } from "./types";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const RUNNER_MAIN = path.join(REPO_ROOT, "sandbox/runner/src/main.ts");
/** The repo's skills folder (the Docker image has its own copy at /skills). */
const SKILLS_DIR = path.join(REPO_ROOT, "skills");
/** tsx's loader, resolved from the runner package so it works whatever the child's cwd is. */
const TSX_LOADER = pathToFileURL(
  path.join(path.dirname(createRequire(RUNNER_MAIN).resolve("tsx/package.json")), "dist/loader.mjs"),
).href;

/**
 * Development driver: runs the runner as a local child process with no isolation.
 * Same protocol and relay as the Docker driver, so the rest of the server can't tell the
 * difference. Never use it for untrusted work.
 */
export class ProcessDriver implements SandboxDriver {
  readonly kind = "process" as const;

  constructor(private readonly root: string, private readonly log: (m: string) => void = () => {}) {}

  workspaceOf(sessionId: string) {
    return path.join(this.root, sessionId, "workspace");
  }

  async start(sessionId: string, opts: StartOptions): Promise<Sandbox> {
    assertSafeId(sessionId);
    const ws = this.workspaceOf(sessionId);
    await Promise.all(["uploads", "outputs", "scratch"].map((d) => mkdir(path.join(ws, d), { recursive: true })));
    const home = path.join(this.root, sessionId, "home");
    await mkdir(home, { recursive: true });

    const child = spawn(process.execPath, ["--import", TSX_LOADER, RUNNER_MAIN], {
      cwd: ws,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        SF_WORKSPACE: ws,
        CLAUDE_CONFIG_DIR: path.join(ws, AGENT_STATE_DIR),
        SF_SKILLS: process.env.SF_SKILLS || SKILLS_DIR,
        ...(opts.browserProxy ? { SF_BROWSER_PROXY: opts.browserProxy, SF_BROWSER_PROXY_TOKEN: opts.relayToken } : {}),
        // Which Chromium the runner launches on this machine (e.g. "chrome" for an installed Chrome).
        ...(process.env.SF_BROWSER_CHANNEL ? { SF_BROWSER_CHANNEL: process.env.SF_BROWSER_CHANNEL } : {}),
        ...(process.env.SF_BROWSER_EXECUTABLE ? { SF_BROWSER_EXECUTABLE: process.env.SF_BROWSER_EXECUTABLE } : {}),
        ANTHROPIC_BASE_URL: opts.relayUrl,
        ANTHROPIC_API_KEY: opts.relayToken,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ...opts.env,
      },
    });
    child.stderr.on("data", (d: Buffer) => this.log(`[${sessionId}] ${d.toString().trimEnd()}`));
    const conn = new RunnerConnection(child.stdin, child.stdout, (line) => this.log(`[${sessionId}] bad line: ${line.slice(0, 200)}`));
    const exited = new Promise<void>((r) => child.once("exit", () => r()));

    return {
      sessionId,
      conn,
      workspacePath: ws,
      putFiles: (localDir, dest) => cp(localDir, path.join(ws, dest), { recursive: true }),
      getFiles: (src, localDir) => cp(path.join(ws, src), localDir, { recursive: true }),
      getFile: async (rel, localPath) => {
        assertOutputPath(rel);
        const outputs = await realpath(path.join(ws, "outputs"));
        const real = await realpath(path.join(ws, rel));
        if (!real.startsWith(`${outputs}${path.sep}`) || !(await lstat(real)).isFile()) throw new Error(`not a deliverable file: ${rel}`);
        await copyFile(real, localPath);
      },
      stop: async () => {
        conn.end();
        const t = setTimeout(() => child.kill("SIGKILL"), 10_000);
        await exited;
        clearTimeout(t);
      },
    };
  }

  async destroy(sessionId: string) {
    assertSafeId(sessionId);
    await rm(path.join(this.root, sessionId), { recursive: true, force: true });
  }
}
