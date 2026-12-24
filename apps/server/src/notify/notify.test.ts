import { mkdtempSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MemoryPushStore } from "../scheduler/store";
import { loadVapidKeys, Notifier, ResendEmail, WebPush, type Notification } from "./index";

const n: Notification = { userId: "u1", kind: "done", title: "Weekly report is ready", body: "Sales up 4%.\n<b>3</b> new deals.", path: "/s/s_1", channels: { email: true, push: true } };

describe("notifications", () => {
  it("email: one message through Resend, escaped, with a link to the run", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    await new ResendEmail({ apiKey: "re_x", from: "Factory <bot@example.com>", to: () => "dana@example.com", appUrl: "https://app.example", fetch: fetch as never }).send(n);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer re_x");
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({ from: "Factory <bot@example.com>", to: ["dana@example.com"], subject: "Weekly report is ready" });
    expect(sent.html).toContain("&lt;b&gt;3&lt;/b&gt;");
    expect(sent.html).toContain('href="https://app.example/s/s_1"');
    expect(sent.text).toContain("https://app.example/s/s_1");
  });

  it("push: every subscription of that person; gone ones are removed; others' aren't touched", async () => {
    const store = new MemoryPushStore();
    store.save("u1", { endpoint: "https://push.example/a", keys: { p256dh: "p", auth: "a" } });
    store.save("u1", { endpoint: "https://push.example/gone", keys: { p256dh: "p", auth: "a" } });
    store.save("u2", { endpoint: "https://push.example/other", keys: { p256dh: "p", auth: "a" } });
    const sent: string[] = [];
    const push = new WebPush({
      store, keys: { publicKey: "k", privateKey: "k" }, subject: "mailto:x@example.com",
      send: async (sub, payload) => {
        if (sub.endpoint.endsWith("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
        sent.push(`${sub.endpoint} ${payload}`);
      },
    });
    await push.send(n);
    expect(sent).toEqual([`https://push.example/a ${JSON.stringify({ title: n.title, body: n.body, url: "/s/s_1", tag: "/s/s_1" })}`]);
    expect(store.list("u1").map((s) => s.endpoint)).toEqual(["https://push.example/a"]);
    expect(store.list("u2")).toHaveLength(1);
  });

  it("sends only on the channels asked for; a failing channel doesn't stop the others", async () => {
    const email = { send: vi.fn(async () => { throw new Error("smtp down"); }) };
    const push = { send: vi.fn(async () => {}) };
    const log: string[] = [];
    const notifier = new Notifier({ email, push, log: (m) => log.push(m) });
    await notifier.notify(n);
    expect(push.send).toHaveBeenCalledTimes(1);
    expect(log.at(-1)).toBe("notify failed: smtp down");
    await notifier.notify({ ...n, channels: { email: false, push: true } });
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it("VAPID keys are made once and kept private", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "sf-vapid-"));
    const a = loadVapidKeys({}, dir);
    expect(loadVapidKeys({}, dir)).toEqual(a);
    expect(statSync(path.join(dir, "vapid.json")).mode & 0o777).toBe(0o600);
    expect(loadVapidKeys({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" }, dir)).toEqual({ publicKey: "pub", privateKey: "priv" });
  });
});
