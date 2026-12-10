import { describe, expect, it } from "vitest";
import { AgentEvent, Envelope } from "./events";

describe("AgentEvent", () => {
  it("accepts a tool call", () => {
    const ev = AgentEvent.parse({ type: "tool_call", id: "t1", name: "Bash", input: { command: "ls" } });
    expect(ev.type).toBe("tool_call");
  });

  it("rejects an unknown type", () => {
    expect(AgentEvent.safeParse({ type: "nope" }).success).toBe(false);
  });

  it("requires a positive seq on envelopes", () => {
    const base = { sessionId: "s", at: new Date().toISOString(), event: { type: "status", state: "done" } };
    expect(Envelope.safeParse({ ...base, seq: 1 }).success).toBe(true);
    expect(Envelope.safeParse({ ...base, seq: 0 }).success).toBe(false);
  });
});
