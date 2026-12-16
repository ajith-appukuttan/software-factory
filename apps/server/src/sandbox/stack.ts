import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { BrowserProxy, type BrowserProxyOptions } from "@sf/webtools/browser-proxy";
import { createRelay, RelayTokens, SignedRelayTokens, type Usage } from "../relay";
import { DockerDriver } from "./dockerDriver";
import { SandboxManager } from "./manager";
import { ProcessDriver } from "./processDriver";
import type { SandboxDriver } from "./types";

export interface SandboxStack {
  manager: SandboxManager;
  driver: SandboxDriver;
  /** Sandboxes get a browser (Stage 13): its egress proxy is running. */
  browser: boolean;
  /** The in-process browser proxy (process driver only), for its per-session visit log. */
  browserProxy?: BrowserProxy;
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
 *
 * The browser (Stage 13) reaches the web only through its own proxy: in-process with the process driver,
 * the browser-proxy container with Docker (SANDBOX_BROWSER_PROXY). BROWSER=off turns the browser off.
 */
export async function createSandboxStack(
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    log?: (m: string) => void;
    onUsage?: (sessionId: string, u: Usage) => void;
    /** Overrides for the in-process browser proxy (tests and the dev:fake demo site only). */
    browserProxy?: Pick<BrowserProxyOptions, "allow" | "resolve" | "ports">;
  } = {},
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
    const browserProxy = env.BROWSER === "off" ? undefined : new BrowserProxy({ authenticate: (u, p) => (u === "sandbox" ? tokens.lookup(p) : undefined), log, ...opts.browserProxy });
    const browserProxyUrl = await browserProxy?.listen();
    const manager = new SandboxManager({ driver, tokens, relayUrl, browserProxyUrl, log });
    log(`sandbox: process driver (no isolation), relay at ${relayUrl}${browserProxyUrl ? `, browser proxy at ${browserProxyUrl}` : ""}`);
    return {
      manager,
      driver,
      browser: !!browserProxy,
      browserProxy,
      close: async () => {
        await manager.shutdown();
        await browserProxy?.close();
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
      browserProxyUrl: env.BROWSER === "off" ? undefined : env.SANDBOX_BROWSER_PROXY ?? "http://browser-proxy:3129",
      log,
    });
    log(`sandbox: docker driver, image ${env.SANDBOX_IMAGE ?? "software-factory-sandbox:latest"}`);
    return { manager, driver, browser: env.BROWSER !== "off", close: () => manager.shutdown() };
  }

  throw new Error(`unknown SANDBOX_DRIVER: ${kind}`);
}
