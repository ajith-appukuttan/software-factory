import { PassThrough } from "node:stream";
import type { RunAgentOptions } from "@sf/agent";
import { runRunner } from "@sf/runner/src/runner";
import type { AgentEvent, HostMsg } from "@sf/shared";
import { RunnerConnection } from "../sandbox/connection";
import type { Sandbox, SandboxDriver } from "../sandbox/types";

export type ScriptedAgent = (opts: RunAgentOptions) => AsyncIterable<AgentEvent>;

/**
 * A sandbox driver for tests: runs the real runner code in-process, with a scripted agent
 * instead of the SDK. Everything between the server and the runner is the real protocol.
 */
export class FakeRunnerDriver implements SandboxDriver {
  readonly kind = "process" as const;
  readonly starts: string[] = [];
  readonly destroyed: string[] = [];
  /** Every HostMsg sent to any runner, in order. */
  readonly hostMessages: { sessionId: string; msg: HostMsg }[] = [];
  private stops = new Map<string, () => Promise<void>>();
  private crashes = new Map<string, () => Promise<void>>();

  constructor(public agent: ScriptedAgent) {}

  async start(sessionId: string): Promise<Sandbox> {
    this.starts.push(sessionId);
    const toRunner = new PassThrough();
    const fromRunner = new PassThrough();
    // The runner writes here; after a crash its output goes nowhere, like a killed process.
    let crashed = false;
    const runnerOut = new PassThrough();
    runnerOut.on("data", (d: Buffer) => {
      if (!crashed) fromRunner.write(d);
    });
    const tap = new PassThrough();
    toRunner.on("data", (d: Buffer) => {
      for (const line of d.toString().split("\n").filter(Boolean)) this.hostMessages.push({ sessionId, msg: JSON.parse(line) });
      tap.write(d);
    });
    toRunner.on("end", () => tap.end());
    const done = runRunner({ input: tap, output: runnerOut, cwd: `/fake/${sessionId}`, agent: (o) => this.agent(o), log: () => {} }).then(() => {
      fromRunner.end();
    });
    const conn = new RunnerConnection(toRunner, fromRunner);
    const stop = async () => {
      conn.end();
      await done;
    };
    this.stops.set(sessionId, stop);
    this.crashes.set(sessionId, async () => {
      crashed = true;
      fromRunner.end(); // output cut off with no exit message
      toRunner.end();
      await done;
    });
    return { sessionId, conn, workspacePath: `/fake/${sessionId}`, putFiles: async () => {}, getFiles: async () => {}, stop };
  }

  async destroy(sessionId: string) {
    this.destroyed.push(sessionId);
  }

  /** Simulates the sandbox dying underneath the server. */
  async crash(sessionId: string) {
    await this.crashes.get(sessionId)?.();
  }
}

/** A promise you can resolve from outside: lets a scripted agent wait for the test. */
export function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { wait: () => p, open };
}
