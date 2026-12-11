/**
 * The docker-compose network layout, for real: a sandbox on an internal-only network
 * reaches the relay container (which holds the key) and nothing else. Skipped unless
 * SF_DOCKER_TEST_IMAGE is set. Uses the sandbox image to run the bundled relay too.
 */
import { chmod, mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import Docker from "dockerode";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerMsg } from "@sf/shared";
import { SignedRelayTokens } from "../relay";
import { startFakeModel, type FakeModel } from "../test/fakeModel";
import { containerName, DockerDriver } from "./dockerDriver";
import type { Sandbox } from "./types";

const IMAGE = process.env.SF_DOCKER_TEST_IMAGE;
const docker = new Docker();
const tag = Date.now().toString(36);
const INTERNAL = `sf-it-sandbox-${tag}`;
const OUTSIDE = `sf-it-outside-${tag}`;
const SECRET = "integration-test-secret-".padEnd(40, "x");
const SID = `net${tag}`;

describe.skipIf(!IMAGE)("sandbox network isolation (integration)", () => {
  let model: FakeModel;
  let relay: Docker.Container;
  let driver: DockerDriver;
  let sb: Sandbox;
  let dir: string;
  let modelUrlFromOutside: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "sf-net-it-"));
    await chmod(dir, 0o755);
    await build({
      entryPoints: [path.resolve(import.meta.dirname, "../relay/main.ts")],
      bundle: true, platform: "node", target: "node22", format: "esm", outfile: path.join(dir, "relay.mjs"), logLevel: "silent",
    });
    await chmod(path.join(dir, "relay.mjs"), 0o644);
    await docker.createNetwork({ Name: INTERNAL, Internal: true });
    await docker.createNetwork({ Name: OUTSIDE, Driver: "bridge" });
    const gw = (await docker.getNetwork(OUTSIDE).inspect()).IPAM!.Config![0]!.Gateway as string;

    model = await startFakeModel(() => ({ text: "Hello through the relay container." }));
    // startFakeModel listens on 127.0.0.1; expose it on all interfaces for the relay container.
    const port = Number(new URL(model.url).port);
    modelUrlFromOutside = `http://${gw}:${await forwardPort(port)}`;

    relay = await docker.createContainer({
      Image: IMAGE!,
      name: `sf-it-relay-${tag}`,
      Entrypoint: ["node", "/relay/relay.mjs"],
      Env: ["ANTHROPIC_API_KEY=sk-real-key-in-relay-only", `RELAY_SECRET=${SECRET}`, `RELAY_UPSTREAM=${modelUrlFromOutside}`],
      HostConfig: { Binds: [`${dir}:/relay:ro`], NetworkMode: OUTSIDE, ReadonlyRootfs: true, CapDrop: ["ALL"] },
    });
    await docker.getNetwork(INTERNAL).connect({ Container: relay.id, EndpointConfig: { Aliases: ["relay"] } });
    await relay.start();

    driver = new DockerDriver({ image: IMAGE!, network: INTERNAL });
    const tokens = new SignedRelayTokens(SECRET);
    sb = await driver.start(SID, { relayUrl: "http://relay:8790", relayToken: tokens.issue(SID) });
    await sb.conn.ready(60_000);
  }, 120_000);

  afterAll(async () => {
    await sb?.stop().catch(() => {});
    await driver?.destroy(SID).catch(() => {});
    await relay?.remove({ force: true }).catch(() => {});
    for (const n of [INTERNAL, OUTSIDE]) await docker.getNetwork(n).remove().catch(() => {});
    await model?.close();
    await stopForwards();
    await rm(dir, { recursive: true, force: true });
  }, 60_000);

  const nodeIn = async (code: string) => {
    const ex = await docker.getContainer(containerName(SID)).exec({ Cmd: ["node", "-e", code], AttachStdout: true, AttachStderr: true });
    const s = await ex.start({ hijack: true, stdin: false });
    let out = "";
    const sink = { write: (d: Buffer) => void (out += d.toString()) } as unknown as NodeJS.WritableStream;
    docker.modem.demuxStream(s, sink, sink);
    await new Promise((r) => s.on("end", r));
    return out.trim();
  };
  const probe = (url: string, key?: string) =>
    nodeIn(`fetch(${JSON.stringify(url)}, { method: ${key ? "'POST'" : "'GET'"}, headers: ${JSON.stringify(key ? { "x-api-key": key } : {})}, body: ${key ? "'{}'" : "undefined"}, signal: AbortSignal.timeout(4000) })
      .then(r => console.log("status", r.status)).catch(e => console.log("blocked", e.cause?.code ?? e.name))`);

  it("runs the agent through the relay container", async () => {
    sb.conn.send({ t: "start", prompt: "say hello", config: { model: "claude-fake" } });
    const msgs: RunnerMsg[] = [];
    for await (const m of sb.conn.messages()) {
      msgs.push(m);
      if (m.t === "exit") break;
    }
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "done" });
    expect(JSON.stringify(msgs)).toContain("Hello through the relay container.");
  }, 120_000);

  it("can reach the relay", async () => {
    expect(await probe("http://relay:8790/health")).toBe("status 200");
  });

  it("cannot reach anything else, including the model API directly", async () => {
    expect(await probe(modelUrlFromOutside)).toMatch(/^blocked/);
    expect(await probe("http://1.1.1.1/")).toMatch(/^blocked/);
  }, 30_000);

  it("the relay refuses forged tokens", async () => {
    const forged = new SignedRelayTokens("another-secret-entirely-".padEnd(40, "y")).issue(SID);
    expect(await probe("http://relay:8790/v1/messages", forged)).toBe("status 401");
  });
});

// ---- helpers: expose the fake model (bound to 127.0.0.1) on all interfaces ----
const forwards: import("node:net").Server[] = [];
async function forwardPort(target: number): Promise<number> {
  const net = await import("node:net");
  const srv = net.createServer((sock) => {
    const up = net.connect(target, "127.0.0.1");
    sock.pipe(up).pipe(sock);
    up.on("error", () => sock.destroy());
    sock.on("error", () => up.destroy());
  });
  await new Promise<void>((r) => srv.listen(0, "0.0.0.0", () => r()));
  forwards.push(srv);
  return (srv.address() as AddressInfo).port;
}
async function stopForwards() {
  await Promise.all(forwards.map((s) => new Promise((r) => s.close(r))));
}
