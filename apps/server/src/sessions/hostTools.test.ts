import { describe, expect, it } from "vitest";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { FakeRunnerDriver, gate } from "../test/fakeRunnerDriver";
import { SessionService, type HostTools } from "./service";
import { MemorySessionStore } from "./store";

/** Host tools that echo, with a per-run call count so we can see limits reset between runs. */
function echoTools(): HostTools & { runs: number } {
  const t = {
    runs: 0,
    available: () => ["web_fetch"],
    forRun() {
      t.runs++;
      let calls = 0;
      return async (name: string, input: unknown) => ({ ok: true, content: `${name} #${++calls} ${JSON.stringify(input)}` });
    },
  };
  return t;
}

function setup(hostTools?: HostTools) {
  const held = gate();
  const driver = new FakeRunnerDriver(async function* () {
    await held.wait();
    yield { type: "assistant_text", id: "m", delta: "ok" };
  });
  const bus = new EventBus(new MemoryEventStore());
  const svc = new SessionService({
    sessions: new MemorySessionStore(), bus, textBatchMs: 5, hostTools,
    sandboxes: new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" }),
  });
  const results = (sid: string) => driver.hostMessages.filter((h) => h.sessionId === sid && h.msg.t === "host_tool_result").map((h) => h.msg);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { driver, svc, held, results, settle };
}

describe("host tools", () => {
  it("tells the runner which host tools exist, and answers its calls", async () => {
    const tools = echoTools();
    const { driver, svc, results, settle } = setup(tools);
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "go", attachments: [] });
    const start = driver.hostMessages.find((h) => h.msg.t === "start")!.msg;
    expect(start).toMatchObject({ config: { hostTools: ["web_fetch"] } });

    driver.emit(s.id, { t: "host_tool", reqId: "r1", name: "web_fetch", input: { url: "https://example.com" } });
    driver.emit(s.id, { t: "host_tool", reqId: "r2", name: "web_search", input: { query: "x" } });
    await settle();
    expect(results(s.id)).toEqual([
      { t: "host_tool_result", reqId: "r1", ok: true, content: 'web_fetch #1 {"url":"https://example.com"}' },
      { t: "host_tool_result", reqId: "r2", ok: false, content: "web_search isn't available." },
    ]);
  });

  it("gives each run fresh limits", async () => {
    const tools = echoTools();
    const { driver, svc, held, results, settle } = setup(tools);
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "first", attachments: [] });
    driver.emit(s.id, { t: "host_tool", reqId: "a", name: "web_fetch", input: {} });
    driver.emit(s.id, { t: "host_tool", reqId: "b", name: "web_fetch", input: {} });
    await settle();
    held.open();
    await settle();
    await svc.send("u1", s.id, { text: "second", attachments: [] });
    driver.emit(s.id, { t: "host_tool", reqId: "c", name: "web_fetch", input: {} });
    await settle();
    expect(results(s.id).map((r) => (r as { content: string }).content.split(" ")[1])).toEqual(["#1", "#2", "#1"]);
    expect(tools.runs).toBe(2);
  });

  it("without host tools, nothing is offered and calls are refused", async () => {
    const { driver, svc, results, settle } = setup();
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "go", attachments: [] });
    expect(driver.hostMessages.find((h) => h.msg.t === "start")!.msg).not.toHaveProperty("config.hostTools");
    driver.emit(s.id, { t: "host_tool", reqId: "r1", name: "web_fetch", input: {} });
    await settle();
    expect(results(s.id)).toEqual([{ t: "host_tool_result", reqId: "r1", ok: false, content: "web_fetch isn't available." }]);
  });
});
