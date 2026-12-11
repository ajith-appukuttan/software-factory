import { describe, expect, it } from "vitest";
import { createSandboxStack } from "./stack";

describe("createSandboxStack", () => {
  it("requires an API key for the process driver", async () => {
    await expect(createSandboxStack({})).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
  it("requires a relay secret for the docker driver", async () => {
    await expect(createSandboxStack({ SANDBOX_DRIVER: "docker" })).rejects.toThrow(/RELAY_SECRET/);
  });
  it("rejects unknown drivers", async () => {
    await expect(createSandboxStack({ SANDBOX_DRIVER: "vm" })).rejects.toThrow(/unknown/);
  });
  it("builds a process stack with an in-process relay", async () => {
    const s = await createSandboxStack({ ANTHROPIC_API_KEY: "sk-x", DATA_DIR: "/tmp/sf-stack-test" });
    expect(s.driver.kind).toBe("process");
    await s.close();
  });
  it("builds a docker stack without needing the real key", async () => {
    const s = await createSandboxStack({ SANDBOX_DRIVER: "docker", RELAY_SECRET: "s".repeat(40) });
    expect(s.driver.kind).toBe("docker");
    await s.close();
  });
});
