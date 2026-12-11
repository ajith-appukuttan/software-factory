import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { RunAgentOptions } from "@sf/agent";
import { RunnerMsg, readLines, type AgentEvent, type HostMsg } from "@sf/shared";
import { runRunner } from "./runner";

/** Drives a runner over in-memory pipes, like the host would. */
function harness(agent: (o: RunAgentOptions) => AsyncIterable<AgentEvent>) {
  const toRunner = new PassThrough();
  const fromRunner = new PassThrough();
  const logs: string[] = [];
  const done = runRunner({ input: toRunner, output: fromRunner, cwd: "/ws", agent, log: (m) => logs.push(m) });
  const lines = readLines(fromRunner)[Symbol.asyncIterator]();
  return {
    send: (m: HostMsg) => toRunner.write(`${JSON.stringify(m)}\n`),
    sendRaw: (s: string) => toRunner.write(s),
    next: async (): Promise<RunnerMsg> => RunnerMsg.parse(JSON.parse((await lines.next()).value)),
    /** Reads messages until one matches. */
    until: async (pred: (m: RunnerMsg) => boolean) => {
      const seen: RunnerMsg[] = [];
      for (;;) {
        const m = RunnerMsg.parse(JSON.parse((await lines.next()).value));
        seen.push(m);
        if (pred(m)) return seen;
      }
    },
    close: async () => {
      toRunner.end();
      await done;
    },
    logs,
  };
}

const simpleAgent = async function* (o: RunAgentOptions): AsyncGenerator<AgentEvent> {
  o.onSession?.("sdk-1");
  yield { type: "status", state: "running" };
  yield { type: "assistant_text", id: "m", delta: `got: ${o.prompt} (resume=${o.resume ?? "none"})` };
  yield { type: "status", state: "done" };
};

describe("runner", () => {
  it("says ready, runs, reports the session, events and exit", async () => {
    const h = harness(simpleAgent);
    expect(await h.next()).toMatchObject({ t: "ready" });
    h.send({ t: "start", prompt: "hello", config: {} });
    const msgs = await h.until((m) => m.t === "exit");
    expect(msgs.map((m) => m.t)).toEqual(["sdk_session", "event", "event", "event", "exit"]);
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "done" });
    await h.close();
  });

  it("asks the host for every permission and obeys the answer", async () => {
    let decision: unknown;
    const h = harness(async function* (o) {
      decision = await o.canUseTool("Bash", { command: "ls" }, { signal: new AbortController().signal } as never);
      yield { type: "status", state: "done" };
    });
    await h.next();
    h.send({ t: "start", prompt: "go", config: {} });
    const req = await h.next();
    expect(req).toMatchObject({ t: "permission_request", tool: "Bash", input: { command: "ls" } });
    h.send({ t: "permission_result", reqId: (req as { reqId: string }).reqId, allow: false, message: "no" });
    await h.until((m) => m.t === "exit");
    expect(decision).toEqual({ behavior: "deny", message: "no" });
    await h.close();
  });

  it("runs follow-up messages after the current turn, resuming the conversation", async () => {
    const h = harness(simpleAgent);
    await h.next();
    h.send({ t: "start", prompt: "one", config: {} });
    h.send({ t: "message", text: "two" });
    const first = await h.until((m) => m.t === "exit");
    const second = await h.until((m) => m.t === "exit");
    const text = (ms: RunnerMsg[]) => ms.flatMap((m) => (m.t === "event" && m.event.type === "assistant_text" ? [m.event.delta] : []));
    expect(text(first)).toEqual(["got: one (resume=none)"]);
    expect(text(second)).toEqual(["got: two (resume=sdk-1)"]);
    await h.close();
  });

  it("uses resume from start", async () => {
    const h = harness(simpleAgent);
    await h.next();
    h.send({ t: "start", prompt: "again", resume: "old-session", config: {} });
    const msgs = await h.until((m) => m.t === "exit");
    expect(JSON.stringify(msgs)).toContain("resume=old-session");
    await h.close();
  });

  it("stop aborts the run, denies pending permissions and reports stopped", async () => {
    let decision: unknown;
    const h = harness(async function* (o) {
      yield { type: "status", state: "running" };
      decision = await o.canUseTool("Write", { file_path: "/ws/x" }, { signal: new AbortController().signal } as never);
      await new Promise((r) => (o.signal?.aborted ? r(null) : o.signal?.addEventListener("abort", r)));
      yield { type: "status", state: "idle" };
    });
    await h.next();
    h.send({ t: "start", prompt: "go", config: {} });
    await h.until((m) => m.t === "permission_request");
    h.send({ t: "stop" });
    const msgs = await h.until((m) => m.t === "exit");
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "stopped" });
    expect(decision).toMatchObject({ behavior: "deny" });
    await h.close();
  });

  it("reports agent errors", async () => {
    const h = harness(async function* () {
      yield { type: "status", state: "error", error: "invalid x-api-key" };
    });
    await h.next();
    h.send({ t: "start", prompt: "go", config: {} });
    const msgs = await h.until((m) => m.t === "exit");
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "error", error: "invalid x-api-key" });
    await h.close();
  });

  it("ignores malformed lines and keeps going", async () => {
    const h = harness(simpleAgent);
    await h.next();
    h.sendRaw("not json\n");
    h.sendRaw('{"t":"nope"}\n');
    h.send({ t: "start", prompt: "ok", config: {} });
    await h.until((m) => m.t === "exit");
    expect(h.logs.filter((l) => l.startsWith("ignoring"))).toHaveLength(2);
    await h.close();
  });

  it("stops a running agent when the host disconnects", async () => {
    let aborted = false;
    const h = harness(async function* (o) {
      yield { type: "status", state: "running" };
      await new Promise((r) => o.signal?.addEventListener("abort", r));
      aborted = true;
    });
    await h.next();
    h.send({ t: "start", prompt: "go", config: {} });
    await h.next();
    await h.close();
    expect(aborted).toBe(true);
  });
});
