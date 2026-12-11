import { describe, expect, it } from "vitest";
import { spikePolicy } from "./spikePolicy";
import { isInside } from "./workspace";

const opts = { signal: new AbortController().signal } as Parameters<ReturnType<typeof spikePolicy>>[2];

describe("isInside", () => {
  it("accepts paths in the workspace and rejects escapes", () => {
    expect(isInside("/ws", "/ws/outputs/a.txt")).toBe(true);
    expect(isInside("/ws", "outputs/a.txt")).toBe(true);
    expect(isInside("/ws", "/ws")).toBe(true);
    expect(isInside("/ws", "/ws/../etc/passwd")).toBe(false);
    expect(isInside("/ws", "/wsx/a")).toBe(false);
    expect(isInside("/ws", "/etc/passwd")).toBe(false);
  });
});

describe("spikePolicy", () => {
  const policy = spikePolicy("/ws");

  it("denies writes outside the workspace", async () => {
    const r = await policy("Write", { file_path: "/etc/hosts", content: "x" }, opts);
    expect(r?.behavior).toBe("deny");
  });

  it("allows writes inside the workspace", async () => {
    const r = await policy("Edit", { file_path: "/ws/outputs/a.md" }, opts);
    expect(r?.behavior).toBe("allow");
  });

  it("allows other tools", async () => {
    expect((await policy("Read", { file_path: "/anything" }, opts))?.behavior).toBe("allow");
  });
});
