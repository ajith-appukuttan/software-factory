import { describe, expect, it } from "vitest";
import { HostMsg, RunnerMsg, encodeLine } from "./runner";
import { readLines } from "./ndjson";

describe("runner protocol", () => {
  it("defaults start config", () => {
    expect(HostMsg.parse({ t: "start", prompt: "go" })).toEqual({ t: "start", prompt: "go", config: {} });
  });
  it("validates runner messages", () => {
    expect(RunnerMsg.safeParse({ t: "event", event: { type: "status", state: "done" } }).success).toBe(true);
    expect(RunnerMsg.safeParse({ t: "event", event: { type: "bogus" } }).success).toBe(false);
  });
  it("encodes one line per message", () => {
    expect(encodeLine({ t: "stop" })).toBe('{"t":"stop"}\n');
  });
});

describe("readLines", () => {
  async function* chunks(...parts: string[]) {
    for (const p of parts) yield new TextEncoder().encode(p);
  }
  it("joins lines split across chunks and skips blanks", async () => {
    const out: string[] = [];
    for await (const l of readLines(chunks('{"a":', "1}\n\n", '{"b":2}\r\n{"c"', ":3}"))) out.push(l);
    expect(out).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });
  it("rejects absurdly long lines", async () => {
    await expect(async () => {
      for await (const _ of readLines(chunks("x".repeat(100)), 10)) void _;
    }).rejects.toThrow(/longer than/);
  });
});
