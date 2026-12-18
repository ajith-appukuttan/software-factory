import { describe, expect, it } from "vitest";
import { MemoryAuditLog } from "../audit/log";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { FakeRunnerDriver, gate } from "../test/fakeRunnerDriver";
import { SessionService } from "./service";
import { MemorySessionStore } from "./store";

describe("subagents in the session service", () => {
  it("passes the settings to the run; an approval says which subagent asked, in the card and the audit log", async () => {
    const held = gate();
    const driver = new FakeRunnerDriver(async function* () {
      await held.wait();
      yield { type: "assistant_text", id: "m", delta: "ok" };
    });
    const bus = new EventBus(new MemoryEventStore());
    const audit = new MemoryAuditLog();
    const svc = new SessionService({
      sessions: new MemorySessionStore(), bus, audit, textBatchMs: 5,
      subagents: { enabled: true, fastModel: "claude-haiku-5-5", tokenBudget: 50_000 },
      sandboxes: new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" }),
    });
    const s = await svc.create("u1", "t");
    await svc.send("u1", s.id, { text: "go", attachments: [] });
    expect(driver.hostMessages.find((h) => h.msg.t === "start")!.msg).toMatchObject({ config: { subagents: { enabled: true, fastModel: "claude-haiku-5-5", tokenBudget: 50_000 } } });

    driver.emit(s.id, { t: "permission_request", reqId: "r1", tool: "mcp__sf__browser", input: { action: "purchase", host: "shop.example", url: "https://shop.example/cart", element: "button \"Buy\"" }, agent: "Worker: " + "x".repeat(300) });
    driver.emit(s.id, { t: "permission_request", reqId: "r2", tool: "Read", input: { file_path: "outputs/a.md" }, agent: "Reviewer: Check the memo" });
    await new Promise((r) => setTimeout(r, 30));
    const events = (await bus.replay(s.id, 0)).map((e) => e.event);
    const card = events.find((e) => e.type === "approval_request");
    expect(card).toMatchObject({ by: "Worker: " + "x".repeat(112) });
    expect((card as { by: string }).by).toHaveLength(120);
    const read = (await audit.forSession(s.id)).find((a) => a.tool === "Read");
    expect(read).toMatchObject({ decision: "allow", agent: "Reviewer: Check the memo" });
    await svc.stop("u1", s.id);
  });
});
