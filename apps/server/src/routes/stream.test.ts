import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Envelope } from "@sf/shared";
import { gate } from "../test/fakeRunnerDriver";
import { testApp } from "../test/testApp";

const release = gate();
const t = await testApp(async function* (o) {
  // 40 tool calls, then wait for the test before finishing.
  for (let i = 0; i < 40; i++) {
    yield { type: "tool_call", id: `t${i}`, name: "Bash", input: { command: `echo ${i}` } };
    await new Promise((r) => setTimeout(r, 2));
  }
  if (o.prompt === "wait") await release.wait();
});
let base = "";

beforeAll(async () => {
  await t.app.listen({ port: 0, host: "127.0.0.1" });
  base = `ws://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
});
afterAll(() => t.app.close());

/** Opens a stream and collects envelopes until `stop` returns true. */
function stream(id: string, after: number, stop: (e: Envelope, all: Envelope[]) => boolean) {
  return new Promise<{ got: Envelope[]; code?: number }>((resolve, reject) => {
    const got: Envelope[] = [];
    const ws = new WebSocket(`${base}/sessions/${id}/stream?after=${after}`);
    ws.onmessage = (m) => {
      const env = JSON.parse(String(m.data)) as Envelope;
      got.push(env);
      if (stop(env, got)) ws.close();
    };
    ws.onclose = (ev) => resolve({ got, code: ev.code });
    ws.onerror = () => {};
    setTimeout(() => reject(new Error(`timeout; got ${got.length}`)), 10_000);
  });
}

const isDone = (e: Envelope) => e.event.type === "status" && (e.event.state === "done" || e.event.state === "error");
const contiguous = (seqs: number[], from: number) => seqs.every((s, i) => s === from + i);

describe("event stream", () => {
  it("joining mid-run replays history then streams live, with no gaps or repeats", async () => {
    const s = await t.sessions.create("local");
    await t.sessions.send("local", s.id, { text: "go", attachments: [] });
    await new Promise((r) => setTimeout(r, 30)); // some events exist, more are coming
    const { got } = await stream(s.id, 0, isDone);
    const seqs = got.map((e) => e.seq);
    expect(contiguous(seqs, 1)).toBe(true);
    expect(got.filter((e) => e.event.type === "tool_call")).toHaveLength(40);
  });

  it("reconnecting with ?after= picks up exactly where it left off", async () => {
    const s = await t.sessions.create("local");
    await t.sessions.send("local", s.id, { text: "go", attachments: [] });
    const first = await stream(s.id, 0, (_e, all) => all.length === 10);
    const last = first.got.at(-1)!.seq;
    const second = await stream(s.id, last, isDone);
    const seqs = [...first.got, ...second.got].map((e) => e.seq);
    expect(contiguous(seqs, 1)).toBe(true);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("delivers events published after the client connected", async () => {
    const s = await t.sessions.create("local");
    const p = stream(s.id, 0, isDone);
    await new Promise((r) => setTimeout(r, 50));
    await t.sessions.send("local", s.id, { text: "wait", attachments: [] });
    setTimeout(() => release.open(), 100);
    const { got } = await p;
    expect(got[0]!.event.type).toBe("user_message");
    expect(contiguous(got.map((e) => e.seq), 1)).toBe(true);
  });

  it("closes with 4404 for an unknown session", async () => {
    const { code } = await stream("s_nope", 0, () => false);
    expect(code).toBe(4404);
  });
});
