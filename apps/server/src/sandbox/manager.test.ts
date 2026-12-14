import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { RelayTokens } from "../relay";
import { RunnerConnection } from "./connection";
import { SandboxManager } from "./manager";
import type { Sandbox, SandboxDriver } from "./types";

function fakeDriver() {
  const started: string[] = [];
  const stopped: string[] = [];
  const driver: SandboxDriver = {
    kind: "process",
    async start(sessionId) {
      started.push(sessionId);
      const stdout = new PassThrough();
      stdout.write('{"t":"ready","version":"test"}\n');
      const sb: Sandbox = {
        sessionId,
        conn: new RunnerConnection(new PassThrough(), stdout),
        workspacePath: "/workspace",
        putFiles: vi.fn(),
        getFiles: vi.fn(),
        getFile: vi.fn(),
        stop: async () => void stopped.push(sessionId),
      };
      return sb;
    },
    destroy: vi.fn(async () => {}),
  };
  return { driver, started, stopped };
}

describe("SandboxManager", () => {
  it("starts one sandbox per session, even with concurrent requests", async () => {
    const { driver, started } = fakeDriver();
    const m = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" });
    const [a, b] = await Promise.all([m.get("s1"), m.get("s1")]);
    expect(a).toBe(b);
    expect(started).toEqual(["s1"]);
  });

  it("issues a relay token on start and revokes it on stop", async () => {
    const { driver } = fakeDriver();
    const tokens = new RelayTokens();
    const issue = vi.spyOn(tokens, "issue");
    const m = new SandboxManager({ driver, tokens, relayUrl: "http://relay" });
    await m.get("s1");
    const token = issue.mock.results[0]!.value as string;
    expect(tokens.lookup(token)).toBe("s1");
    await m.stop("s1");
    expect(tokens.lookup(token)).toBeUndefined();
  });

  it("stops idle sandboxes and keeps active ones", async () => {
    const { driver, stopped } = fakeDriver();
    const m = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay", idleMs: 1000 });
    await m.get("old");
    await m.get("new");
    const later = Date.now() + 2000;
    m.touch("new");
    vi.spyOn(Date, "now").mockReturnValue(later);
    m.touch("new");
    vi.restoreAllMocks();
    expect(await m.gc(later + 10)).toEqual(["old"]);
    expect(stopped).toEqual(["old"]);
    expect(m.isRunning("new")).toBe(true);
  });

  it("destroy stops and deletes the workspace", async () => {
    const { driver, stopped } = fakeDriver();
    const m = new SandboxManager({ driver, tokens: new RelayTokens(), relayUrl: "http://relay" });
    await m.get("s1");
    await m.destroy("s1");
    expect(stopped).toEqual(["s1"]);
    expect(driver.destroy).toHaveBeenCalledWith("s1");
  });

  it("rejects unsafe session ids before touching Docker", async () => {
    const { DockerDriver } = await import("./dockerDriver");
    const d = new DockerDriver({ image: "x", network: "n", docker: {} as never });
    await expect(d.start("../../etc", { relayUrl: "r", relayToken: "t" })).rejects.toThrow(/unsafe/);
  });
});
