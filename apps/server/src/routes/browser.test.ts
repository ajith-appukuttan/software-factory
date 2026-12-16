import { afterAll, describe, expect, it } from "vitest";
import { testApp } from "../test/testApp";

const t = await testApp(async function* () {
  yield { type: "assistant_text", id: "m", delta: "ok" };
});
afterAll(() => t.app.close());

describe("browser routes", () => {
  it("frame is empty until the browser shows something; input and done need a hand-off; input is checked", async () => {
    const s = (await t.app.inject({ method: "POST", url: "/sessions" })).json() as { id: string };
    expect((await t.app.inject({ method: "GET", url: `/sessions/${s.id}/browser/frame` })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: `/sessions/s_nope/browser/frame` })).statusCode).toBe(404);

    const input = (payload: unknown) => t.app.inject({ method: "POST", url: `/sessions/${s.id}/browser/input`, payload: payload as object });
    expect((await input({ kind: "type", text: "hi" })).statusCode).toBe(409);
    expect((await t.app.inject({ method: "POST", url: `/sessions/${s.id}/browser/done` })).statusCode).toBe(409);
    for (const bad of [{ kind: "click", x: 5000, y: 1 }, { kind: "key", key: "F12" }, { kind: "eval", code: "x" }, { kind: "type", text: "x".repeat(2001) }]) {
      expect((await input(bad)).statusCode, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    expect((await t.app.inject({ method: "POST", url: `/sessions/${s.id}/browser/input`, payload: "x".repeat(9000), headers: { "content-type": "application/json" } })).statusCode).toBe(413);
  });
});
