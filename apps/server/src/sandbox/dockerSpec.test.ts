import { describe, expect, it } from "vitest";
import { DockerDriver } from "./dockerDriver";

const driver = new DockerDriver({
  image: "software-factory-sandbox:latest",
  network: "sf-sandbox-net",
  runtime: "runsc",
  egressProxy: "http://egress:3128",
  noProxy: "relay",
  docker: {} as never,
});
const spec = driver.containerSpec("abc123", { relayUrl: "http://relay:8790", relayToken: "sfr_token" });
const hc = spec.HostConfig!;

describe("sandbox container settings", () => {
  it("is locked down", () => {
    expect(hc.ReadonlyRootfs).toBe(true);
    expect(hc.CapDrop).toEqual(["ALL"]);
    expect(hc.SecurityOpt).toContain("no-new-privileges");
    expect(hc.Privileged).toBe(false);
    expect(hc.Runtime).toBe("runsc");
  });
  it("has resource limits and no extra swap", () => {
    expect(hc.Memory).toBe(2 * 1024 ** 3);
    expect(hc.MemorySwap).toBe(hc.Memory);
    expect(hc.NanoCpus).toBe(1e9);
    expect(hc.PidsLimit).toBe(256);
  });
  it("only joins the sandbox network and mounts only its own workspace", () => {
    expect(hc.NetworkMode).toBe("sf-sandbox-net");
    expect(hc.Binds).toEqual(["sf-ws-abc123:/workspace"]);
    expect(JSON.stringify(hc)).not.toContain("docker.sock");
  });
  it("gets the relay token, never a real key", () => {
    expect(spec.Env).toContain("ANTHROPIC_API_KEY=sfr_token");
    expect(spec.Env).toContain("ANTHROPIC_BASE_URL=http://relay:8790");
    expect(spec.Env).toContain("HTTPS_PROXY=http://egress:3128");
    expect(spec.Env).toContain("NO_PROXY=relay");
    expect(spec.Env!.join(" ")).not.toMatch(/sk-ant/);
  });
});
