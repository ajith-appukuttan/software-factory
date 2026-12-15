/**
 * Docker driver against a real container. Skipped unless SF_DOCKER_TEST_IMAGE names a
 * sandbox image (CI builds the real one; locally any image with the runner works).
 *
 *   SF_DOCKER_TEST_IMAGE=software-factory-sandbox:latest pnpm --filter @sf/server test
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import Docker from "dockerode";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerMsg } from "@sf/shared";
import { createRelay, RelayTokens } from "../relay";
import { hasToolResult, startFakeModel, type FakeModel } from "../test/fakeModel";
import { containerName, DockerDriver } from "./dockerDriver";
import type { Sandbox } from "./types";

const IMAGE = process.env.SF_DOCKER_TEST_IMAGE;
const NET = "sf-test-net";
const docker = new Docker();
const SID = `it${Date.now().toString(36)}`;

describe.skipIf(!IMAGE)("docker sandbox (integration)", () => {
  let model: FakeModel;
  let relay: Server;
  let driver: DockerDriver;
  let sb: Sandbox;
  let tmp: string;
  const tokens = new RelayTokens();

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "sf-docker-it-"));
    await docker.createNetwork({ Name: NET, Driver: "bridge" }).catch((e: { statusCode?: number }) => {
      if (e.statusCode !== 409) throw e;
    });
    const gateway = (await docker.getNetwork(NET).inspect()).IPAM!.Config![0]!.Gateway as string;
    model = await startFakeModel((body) =>
      hasToolResult(body)
        ? { text: "Done." }
        : { toolUse: { name: "Write", input: { file_path: "/workspace/outputs/hello.txt", content: "from the container\n" } } },
    );
    relay = createRelay({ apiKey: "sk-test", tokens, upstream: model.url });
    await new Promise<void>((r) => relay.listen(0, "0.0.0.0", () => r()));
    driver = new DockerDriver({ image: IMAGE!, network: NET, memoryBytes: 512 * 1024 ** 2, pidsLimit: 64 });
    sb = await driver.start(SID, { relayUrl: `http://${gateway}:${(relay.address() as AddressInfo).port}`, relayToken: tokens.issue(SID) });
    await sb.conn.ready(60_000);
  }, 120_000);

  afterAll(async () => {
    await sb?.stop().catch(() => {});
    await driver?.destroy(SID).catch(() => {});
    await new Promise((r) => relay?.close(r));
    await model?.close();
    await rm(tmp, { recursive: true, force: true });
  }, 60_000);

  const exec = async (cmd: string[]) => {
    const ex = await docker.getContainer(containerName(SID)).exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
    const stream = await ex.start({ hijack: true, stdin: false });
    let out = "";
    const sink = { write: (d: Buffer) => void (out += d.toString()) } as unknown as NodeJS.WritableStream;
    docker.modem.demuxStream(stream, sink, sink);
    await new Promise((r) => stream.on("end", r));
    return { code: (await ex.inspect()).ExitCode, out };
  };

  it("runs the agent in the container through the relay", async () => {
    sb.conn.send({ t: "start", prompt: "write hello", config: { model: "claude-fake" } });
    const msgs: RunnerMsg[] = [];
    for await (const m of sb.conn.messages()) {
      msgs.push(m);
      if (m.t === "permission_request") sb.conn.send({ t: "permission_result", reqId: m.reqId, allow: true });
      if (m.t === "exit") break;
    }
    expect(msgs.at(-1)).toEqual({ t: "exit", reason: "done" });
    await sb.getFiles("outputs", tmp);
    expect(await readFile(path.join(tmp, "hello.txt"), "utf8")).toBe("from the container\n");
  }, 120_000);

  it("runs as a non-root user with no capabilities", async () => {
    expect((await exec(["id", "-u"])).out.trim()).toBe("1000");
    const status = (await exec(["cat", "/proc/self/status"])).out;
    expect(/CapEff:\s*0+$/m.test(status)).toBe(true);
  });

  it("has a read-only root filesystem and a writable workspace", async () => {
    expect((await exec(["touch", "/etc/x"])).code).not.toBe(0);
    expect((await exec(["touch", "/opt/sf/x"])).code).not.toBe(0);
    expect((await exec(["touch", "/workspace/scratch/ok"])).code).toBe(0);
    expect((await exec(["touch", "/tmp/ok"])).code).toBe(0);
  });

  it("holds no real API key", async () => {
    const env = (await exec(["env"])).out;
    expect(env).toContain("ANTHROPIC_API_KEY=sfr_");
    expect(env).not.toContain("sk-test");
  });

  it("enforces the process limit", async () => {
    const r = await exec(["node", "-e", `
      const { spawn } = require("child_process"); let ok = 0, failed = 0;
      for (let i = 0; i < 200; i++) { try { const c = spawn("sleep", ["5"]); c.on("error", () => failed++); ok++; } catch { failed++; } }
      setTimeout(() => { console.log(JSON.stringify({ ok, failed })); process.exit(0); }, 1500);`]);
    const { failed } = JSON.parse(r.out.trim().split("\n").pop()!);
    expect(failed).toBeGreaterThan(0);
  }, 30_000);

  it("enforces the memory limit", async () => {
    const r = await exec(["node", "-e", "const a=[]; for(;;) a.push(Buffer.alloc(64*1024*1024, 1));"]);
    expect(r.code).not.toBe(0); // OOM-killed (137) or heap failure, but the container survives
    expect((await exec(["id", "-u"])).code).toBe(0);
  }, 60_000);

  it("copies files in, owned by the sandbox user, and keeps them across restarts", async () => {
    const local = path.join(tmp, "in");
    await (await import("node:fs/promises")).mkdir(local, { recursive: true });
    await writeFile(path.join(local, "data.csv"), "a,b\n1,2\n");
    await sb.putFiles(local, "uploads");
    expect((await exec(["stat", "-c", "%u", "/workspace/uploads/data.csv"])).out.trim()).toBe("1000");
    await sb.stop();
    const gateway = (await docker.getNetwork(NET).inspect()).IPAM!.Config![0]!.Gateway as string;
    sb = await driver.start(SID, { relayUrl: `http://${gateway}:${(relay.address() as AddressInfo).port}`, relayToken: tokens.issue(SID) });
    await sb.conn.ready(60_000);
    expect((await exec(["cat", "/workspace/uploads/data.csv"])).out).toBe("a,b\n1,2\n");
  }, 120_000);

  it("copies out a delivered file, and refuses links and paths outside outputs/", async () => {
    await exec(["sh", "-c", "echo 'final report' > /workspace/outputs/report.md"]);
    await exec(["node", "-e", "require('fs').symlinkSync('/etc/passwd', '/workspace/outputs/link.txt')"]);
    const dest = path.join(tmp, "report-copy.md");
    await sb.getFile("outputs/report.md", dest);
    expect(await readFile(dest, "utf8")).toBe("final report\n");
    await expect(sb.getFile("outputs/link.txt", path.join(tmp, "link"))).rejects.toThrow(/not a deliverable/);
    await expect(sb.getFile("outputs/missing.md", path.join(tmp, "m"))).rejects.toThrow(/not a deliverable.*not found/);
    await expect(sb.getFile("uploads/data.csv", path.join(tmp, "x"))).rejects.toThrow(/not a deliverable/);
    await expect(sb.getFile("outputs/../uploads/data.csv", path.join(tmp, "x"))).rejects.toThrow(/not a deliverable/);
  });

  it("refuses paths outside the workspace", async () => {
    await expect(sb.putFiles(tmp, "../etc")).rejects.toThrow(/outside workspace/);
    await expect(sb.getFiles("../../etc", tmp)).rejects.toThrow(/outside workspace/);
  });

  it("after a restart, removes containers left by the old server but keeps their workspaces", async () => {
    await exec(["sh", "-c", "echo kept > /workspace/outputs/kept.txt"]);
    // A new driver, as in a new server process: the old container is still there.
    const fresh = new DockerDriver({ image: IMAGE!, network: NET });
    expect(await fresh.removeStale()).toContain(SID);
    expect(await fresh.listSandboxes()).not.toContain(SID);
    const gateway = (await docker.getNetwork(NET).inspect()).IPAM!.Config![0]!.Gateway as string;
    sb = await driver.start(SID, { relayUrl: `http://${gateway}:${(relay.address() as AddressInfo).port}`, relayToken: tokens.issue(SID) });
    await sb.conn.ready(60_000);
    expect((await exec(["cat", "/workspace/outputs/kept.txt"])).out).toBe("kept\n");
    expect((await exec(["sh", "-c", "echo $CLAUDE_CONFIG_DIR"])).out.trim()).toBe("/workspace/.agent");
  }, 120_000);
});
