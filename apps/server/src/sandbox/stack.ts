import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { createRelay, RelayTokens, SignedRelayTokens, type Usage } from "../relay";
import { DockerDriver } from "./dockerDriver";
import { SandboxManager } from "./manager";
import { ProcessDriver } from "./processDriver";
import type { SandboxDriver } from "./types";

export interface SandboxStack {
  manager: SandboxManager;
  driver: SandboxDriver;
  close(): Promise<void>;
}

/**
 * Builds the sandbox setup from environment settings.
 *
 * SANDBOX_DRIVER=process (default, development): runner as a local child process, with the
 *   relay inside this process. Needs ANTHROPIC_API_KEY. No isolation.
 * SANDBOX_DRIVER=docker: one hardened container per session; the relay is its own service
 *   (docker-compose.yml). Needs RELAY_SECRET shared with the relay. This process never
 *   passes the real API key to sandboxes.
 */
export async function createSandboxStack(
  env: NodeJS.ProcessEnv = process.env,
  opts: { log?: (m: string) => void; onUsage?: (sessionId: string, u: Usage) => void } = {},
): Promise<SandboxStack> {
  const log = opts.log ?? (() => {});
  const kind = env.SANDBOX_DRIVER ?? "process";

  if (kind === "process") {
    const apiKey = env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is required for SANDBOX_DRIVER=process");
    const tokens = new RelayTokens();
    const relay: Server = createRelay({ apiKey, tokens, upstream: env.RELAY_UPSTREAM, log, onUsage: opts.onUsage });
    await new Promise<void>((r) => relay.listen(Number(env.RELAY_PORT ?? 0), "127.0.0.1", () => r()));
    const relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
    const driver = new ProcessDriver(path.resolve(env.DATA_DIR ?? "./data", "sandboxes"), log);
    const manager = new SandboxManager({ driver, tokens, relayUrl, log });
    log(`sandbox: process driver (no isolation), relay at ${relayUrl}`);
    return {
      manager,
      driver,
      close: async () => {
        await manager.shutdown();
        await new Promise((r) => relay.close(r));
      },
    };
  }

  if (kind === "docker") {
    const secret = env.RELAY_SECRET;
    if (!secret) throw new Error("RELAY_SECRET is required for SANDBOX_DRIVER=docker");
    const driver = new DockerDriver({
      image: env.SANDBOX_IMAGE ?? "software-factory-sandbox:latest",
      network: env.SANDBOX_NETWORK ?? "sf-sandbox-net",
      runtime: env.SANDBOX_RUNTIME || undefined,
      egressProxy: env.SANDBOX_EGRESS_PROXY ?? "http://egress:3128",
      noProxy: "relay",
      log,
    });
    const manager = new SandboxManager({
      driver,
      tokens: new SignedRelayTokens(secret),
      relayUrl: env.SANDBOX_RELAY_URL ?? "http://relay:8790",
      log,
    });
    log(`sandbox: docker driver, image ${env.SANDBOX_IMAGE ?? "software-factory-sandbox:latest"}`);
    return { manager, driver, close: () => manager.shutdown() };
  }

  throw new Error(`unknown SANDBOX_DRIVER: ${kind}`);
}
