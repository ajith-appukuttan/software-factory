import { describe, expect, it } from "vitest";
import { SignedRelayTokens } from "./tokens";

const SECRET = "x".repeat(32);

describe("SignedRelayTokens", () => {
  it("verifies its own tokens without shared state", () => {
    const api = new SignedRelayTokens(SECRET);
    const relay = new SignedRelayTokens(SECRET); // separate process, same secret
    expect(relay.lookup(api.issue("sess_1"))).toBe("sess_1");
  });
  it("rejects tampered, foreign and malformed tokens", () => {
    const t = new SignedRelayTokens(SECRET);
    const token = t.issue("sess_1");
    expect(t.lookup(token.replace("sess_1", "sess_2"))).toBeUndefined();
    expect(new SignedRelayTokens("y".repeat(32)).lookup(token)).toBeUndefined();
    expect(t.lookup("sfs_bad")).toBeUndefined();
    expect(t.lookup(undefined)).toBeUndefined();
  });
  it("expires", () => {
    let now = 1_000_000;
    const t = new SignedRelayTokens(SECRET, 60, () => now);
    const token = t.issue("s");
    now += 61;
    expect(t.lookup(token)).toBeUndefined();
  });
  it("revokes in the same process and re-issue clears it", () => {
    const t = new SignedRelayTokens(SECRET);
    const a = t.issue("s");
    t.revoke("s");
    expect(t.lookup(a)).toBeUndefined();
    expect(t.lookup(t.issue("s"))).toBe("s");
  });
  it("requires a long secret and safe session ids", () => {
    expect(() => new SignedRelayTokens("short")).toThrow();
    expect(() => new SignedRelayTokens(SECRET).issue("a.b")).toThrow();
  });
});
