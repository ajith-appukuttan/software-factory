import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildApp } from "../app";
import { FileStore } from "../files/store";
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
  const files = new FileStore(mkdtempSync(path.join(os.tmpdir(), "sf-testfiles-")));
  const sessions = new SessionService({ sessions: new MemorySessionStore(), bus, sandboxes, files, textBatchMs: 5 });
  const app = await buildApp({ logger: false }, { sessions, bus, files });
  return { app, bus, sessions, driver, sandboxes, files };
}
