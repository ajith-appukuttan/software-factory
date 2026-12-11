import { describe, expect, it, vi } from "vitest";
import type { Envelope } from "@sf/shared";
import { EventBus } from "./bus";
import { MemoryEventStore } from "./store";
import { TextBatcher } from "./textBatcher";

const ev = (n: number) => ({ type: "tool_result" as const, id: `t${n}`, ok: true, summary: String(n) });

describe("EventBus", () => {
  it("numbers events 1..N with no gaps under concurrent publishes", async () => {
    const bus = new EventBus(new MemoryEventStore());
    await Promise.all(Array.from({ length: 1000 }, (_, i) => bus.publish(`s${i % 5}`, ev(i))));
    for (let s = 0; s < 5; s++) {
      const seqs = (await bus.replay(`s${s}`, 0)).map((e) => e.seq);
      expect(seqs).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    }
  });

  it("saves before broadcasting", async () => {
    const store = new MemoryEventStore();
    const bus = new EventBus(store);
    const seenInStore: number[] = [];
    bus.subscribe("s", async (env) => seenInStore.push((await store.after("s", env.seq - 1, 1)).length));
    await bus.publish("s", ev(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(seenInStore).toEqual([1]);
  });

  it("replays after a seq and stops delivering after unsubscribe", async () => {
    const bus = new EventBus(new MemoryEventStore());
    const got: Envelope[] = [];
    const off = bus.subscribe("s", (e) => got.push(e));
    for (let i = 1; i <= 5; i++) await bus.publish("s", ev(i));
    off();
    await bus.publish("s", ev(6));
    expect(got.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await bus.replay("s", 3)).map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(bus.listenerCount("s")).toBe(0);
  });

  it("continues numbering from the store (after a restart)", async () => {
    const store = new MemoryEventStore();
    await new EventBus(store).publish("s", ev(1));
    const env = await new EventBus(store).publish("s", ev(2));
    expect(env.seq).toBe(2);
  });

  it("keeps going when a listener throws", async () => {
    const bus = new EventBus(new MemoryEventStore());
    const good = vi.fn();
    bus.subscribe("s", () => {
      throw new Error("boom");
    });
    bus.subscribe("s", good);
    await bus.publish("s", ev(1));
    expect(good).toHaveBeenCalledOnce();
  });

  it("forget removes a session's log", async () => {
    const bus = new EventBus(new MemoryEventStore());
    await bus.publish("s", ev(1));
    await bus.forget("s");
    expect(await bus.replay("s", 0)).toEqual([]);
    expect((await bus.publish("s", ev(2))).seq).toBe(1);
  });
});

describe("TextBatcher", () => {
  it("merges deltas and flushes on a timer", () => {
    vi.useFakeTimers();
    const out: unknown[] = [];
    const b = new TextBatcher((e) => out.push(e), 250);
    b.push({ type: "assistant_text", id: "m", delta: "Hel" });
    b.push({ type: "assistant_text", id: "m", delta: "lo" });
    expect(out).toEqual([]);
    vi.advanceTimersByTime(250);
    expect(out).toEqual([{ type: "assistant_text", id: "m", delta: "Hello" }]);
    vi.useRealTimers();
  });

  it("flushes pending text before any other event, keeping order", () => {
    const out: { type: string }[] = [];
    const b = new TextBatcher((e) => out.push(e), 10_000);
    b.push({ type: "assistant_text", id: "m", delta: "Let me check." });
    b.push({ type: "tool_call", id: "t", name: "Read", input: {} });
    expect(out.map((e) => e.type)).toEqual(["assistant_text", "tool_call"]);
  });

  it("starts a new event when the message id changes", () => {
    const out: unknown[] = [];
    const b = new TextBatcher((e) => out.push(e), 10_000);
    b.push({ type: "assistant_text", id: "a", delta: "one" });
    b.push({ type: "assistant_text", id: "b", delta: "two" });
    b.flush();
    expect(out).toEqual([
      { type: "assistant_text", id: "a", delta: "one" },
      { type: "assistant_text", id: "b", delta: "two" },
    ]);
  });
});
