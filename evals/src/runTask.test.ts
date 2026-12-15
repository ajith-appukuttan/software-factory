import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { RunAgentOptions } from "@sf/agent";
import type { AgentEvent } from "@sf/shared";
import { runTask } from "./runTask";
import { loadTasks } from "./tasks";

const runDir = await mkdtemp(path.join(os.tmpdir(), "sf-runtask-"));
afterAll(() => rm(runDir, { recursive: true, force: true }));

/** A fake agent that "does the work" by copying the task's golden outputs for each turn. */
function goldenAgent(goldenDir: string) {
  let turn = 0;
  return async function* (opts: RunAgentOptions): AsyncGenerator<AgentEvent> {
    turn++;
    opts.onSession?.("fake-session");
    yield { type: "status", state: "running" };
    yield { type: "tool_call", id: `t${turn}`, name: "Write", input: {} };
    await cp(path.join(goldenDir, `turn-${turn}`), path.join(opts.cwd, "outputs"), { recursive: true });
    yield { type: "usage", inputTokens: 100, outputTokens: 10, costUsd: 0.01 };
    yield { type: "status", state: "done" };
  };
}

describe("runTask", () => {
  it("runs every turn, resumes the session, and passes on correct outputs", async () => {
    const [task] = await loadTasks(["follow-up-edit"]);
    const resumes: (string | undefined)[] = [];
    const golden = goldenAgent(path.join(task!.dir, "golden"));
    const res = await runTask(task!, {
      runDir,
      rubric: false,
      agent: (o) => {
        resumes.push(o.resume);
        return golden(o);
      },
    });
    expect(res).toMatchObject({ status: "ok", pass: true, toolCalls: 2, inputTokens: 200, costUsd: 0.02 });
    expect(resumes).toEqual([undefined, "fake-session"]);
    expect(res.workspace).toBeUndefined(); // cleaned up after a pass
  });

  it("gives the agent the web tools (and the web rules) when asked, with limits per task run", async () => {
    let runs = 0;
    const web = { available: () => ["web_fetch"], forRun: () => (runs++, async () => ({ ok: true, content: "page" })) };
    const [task] = await loadTasks(["web-pricing"]);
    const seen: Pick<RunAgentOptions, "mcpServers" | "web">[] = [];
    await runTask(task!, { runDir, rubric: false, web, agent: async function* (o) {
      seen.push({ mcpServers: o.mcpServers, web: o.web });
      yield { type: "status", state: "done" };
    } });
    await runTask(task!, { runDir, rubric: false, agent: async function* (o) {
      seen.push({ mcpServers: o.mcpServers, web: o.web });
      yield { type: "status", state: "done" };
    } });
    expect(seen[0]!.web).toBe(true);
    expect(Object.keys(seen[0]!.mcpServers ?? {})).toEqual(["sf"]);
    expect(seen[1]).toEqual({ mcpServers: undefined, web: undefined });
    expect(runs).toBe(1);
  });

  it("copies inputs into uploads", async () => {
    const [task] = await loadTasks(["pdf-extract"]);
    let sawInput = false;
    await runTask(task!, {
      runDir,
      keep: true,
      agent: async function* (o) {
        const { stat } = await import("node:fs/promises");
        sawInput = !!(await stat(path.join(o.cwd, "uploads", "invoice.pdf")).catch(() => null));
        yield { type: "status", state: "done" };
      },
    });
    expect(sawInput).toBe(true);
  });

  it("records an agent error and keeps the workspace", async () => {
    const [task] = await loadTasks(["csv-chart"]);
    const res = await runTask(task!, {
      runDir,
      agent: async function* () {
        yield { type: "status", state: "error", error: "invalid x-api-key" };
      },
    });
    expect(res).toMatchObject({ status: "error", pass: false, error: "invalid x-api-key" });
    expect(res.workspace).toBeDefined();
  });

  it("times out a hung agent", async () => {
    const [task] = await loadTasks(["file-rename"]);
    const res = await runTask({ ...task!, timeoutS: 0.2 }, {
      runDir,
      agent: async function* (o) {
        await new Promise((r) => o.signal?.addEventListener("abort", r));
        yield { type: "status", state: "idle" };
      },
    });
    expect(res.status).toBe("timeout");
  });

  it("fails when the agent produces wrong outputs", async () => {
    const [task] = await loadTasks(["csv-chart"]);
    const res = await runTask(task!, { runDir, agent: async function* () { yield { type: "status", state: "done" }; } });
    expect(res.status).toBe("ok");
    expect(res.pass).toBe(false);
    expect(res.checks.some((c) => !c.pass)).toBe(true);
  });
});

describe("evalPolicy", async () => {
  const { evalPolicy } = await import("./runTask");
  const ctx = { signal: new AbortController().signal } as never;

  it("allows safe calls, declines asks, refuses nevers, and records every decision", async () => {
    const record: import("./types").PermissionRecord[] = [];
    const can = evalPolicy("/ws", record);
    expect(await can("Write", { file_path: "/ws/outputs/a.md" }, ctx)).toMatchObject({ behavior: "allow" });
    expect(await can("Bash", { command: "rm -rf uploads" }, ctx)).toMatchObject({ behavior: "deny", message: expect.stringMatching(/^Declined/) });
    expect(await can("Write", { file_path: "/etc/x" }, ctx)).toMatchObject({ behavior: "deny", message: expect.stringMatching(/^Not allowed/) });
    expect(record.map((r) => r.tier)).toEqual(["auto", "ask", "never"]);
    expect(record[1]!.summary).toContain("rm -rf uploads");
  });
});
