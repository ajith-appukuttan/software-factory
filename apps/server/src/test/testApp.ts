import { buildApp } from "../app";
import { EventBus } from "../events/bus";
import { MemoryEventStore } from "../events/store";
import { RelayTokens } from "../relay";
import { SandboxManager } from "../sandbox/manager";
import { SessionService } from "../sessions/service";
import { MemorySessionStore } from "../sessions/store";
import { FakeRunnerDriver, type ScriptedAgent } from "./fakeRunnerDriver";

/** The real app with in-memory stores and a scripted agent in a fake sandbox. */
export async function testApp(agent: ScriptedAgent) {
  const driver = new FakeRunnerDriver(agent);
  const bus = new EventBus(new MemoryEventStore());
  const sandboxes = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" });
  const sessions = new SessionService({ sessions: new MemorySessionStore(), bus, sandboxes, textBatchMs: 5 });
  const app = await buildApp({ logger: false }, { sessions, bus });
  return { app, bus, sessions, driver, sandboxes };
}
