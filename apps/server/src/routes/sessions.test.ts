import { afterAll, describe, expect, it } from "vitest";
import { testApp } from "../test/testApp";

const t = await testApp(async function* (o) {
  yield { type: "assistant_text", id: "m", delta: `echo: ${o.prompt}` };
});
afterAll(() => t.app.close());

const json = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) => t.app.inject({ method, url, payload });

describe("session routes", () => {
  it("creates, lists, gets and renames sessions", async () => {
    const created = await json("POST", "/sessions", { title: "First" });
    expect(created.statusCode).toBe(201);
    const s = created.json();
    expect(s).toMatchObject({ title: "First", status: "idle" });
    expect(s.id).toMatch(/^s_/);

    expect((await json("GET", "/sessions")).json().items.map((x: { id: string }) => x.id)).toContain(s.id);
    expect((await json("GET", `/sessions/${s.id}`)).json()).toMatchObject({ id: s.id, lastSeq: 0, pendingQuestions: [], pendingApprovals: [] });

    const renamed = await json("PATCH", `/sessions/${s.id}`, { title: "Renamed" });
    expect(renamed.json().title).toBe("Renamed");
  });

  it("creates a session with no body", async () => {
    expect((await t.app.inject({ method: "POST", url: "/sessions" })).statusCode).toBe(201);
  });

  it("sends a message and returns its events", async () => {
    const s = (await json("POST", "/sessions")).json();
    expect((await json("POST", `/sessions/${s.id}/messages`, { text: "hello" })).statusCode).toBe(202);
    await new Promise<void>((r) => t.bus.subscribe(s.id, (e) => e.event.type === "status" && e.event.state === "done" && r()));
    const events = (await json("GET", `/sessions/${s.id}/events`)).json().items;
    expect(events.map((e: { event: { type: string } }) => e.event.type)).toEqual(["user_message", "session_updated", "status", "assistant_text", "status"]);
    const tail = (await json("GET", `/sessions/${s.id}/events?after=3`)).json().items;
    expect(tail.map((e: { seq: number }) => e.seq)).toEqual([4, 5]);
  });

  it("validates input", async () => {
    const s = (await json("POST", "/sessions")).json();
    const bad = await json("POST", `/sessions/${s.id}/messages`, { text: "   " });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid_request");
    expect((await json("PATCH", `/sessions/${s.id}`, { title: "" })).statusCode).toBe(400);
    expect((await json("GET", `/sessions/${s.id}/events?limit=0`)).statusCode).toBe(400);
  });

  it("returns 404 for unknown sessions and questions", async () => {
    expect((await json("GET", "/sessions/s_nope")).statusCode).toBe(404);
    expect((await json("POST", "/sessions/s_nope/messages", { text: "x" })).statusCode).toBe(404);
    const s = (await json("POST", "/sessions")).json();
    expect((await json("POST", `/sessions/${s.id}/answers/q_nope`, { answers: {} })).statusCode).toBe(404);
    expect((await json("POST", `/sessions/${s.id}/approvals/a_nope`, { allow: true })).statusCode).toBe(404);
    expect((await json("POST", `/sessions/${s.id}/approvals/a_nope`, {})).statusCode).toBe(400);
  });

  it("deletes a session", async () => {
    const s = (await json("POST", "/sessions")).json();
    expect((await json("DELETE", `/sessions/${s.id}`)).statusCode).toBe(204);
    expect((await json("GET", `/sessions/${s.id}`)).statusCode).toBe(404);
  });

  it("stop on an idle session is a no-op", async () => {
    const s = (await json("POST", "/sessions")).json();
    expect((await json("POST", `/sessions/${s.id}/stop`)).statusCode).toBe(202);
  });
});
