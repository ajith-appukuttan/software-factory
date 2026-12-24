import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateVAPIDKeys, sendNotification } from "web-push";
import type { PushStore } from "../scheduler/store";

export interface Notification {
  userId: string;
  kind: "done" | "waiting" | "failed";
  /** One line: "Weekly sales summary is ready". */
  title: string;
  /** Up to a couple of lines. */
  body: string;
  /** Where to go: the run's session, as a path ("/s/s_…"). */
  path: string;
  channels: { email: boolean; push: boolean };
}

export interface Channel {
  send(n: Notification): Promise<void>;
}

/** Sends a notification on every channel it asks for that's set up. A failing channel is logged, never thrown. */
export class Notifier {
  constructor(private readonly o: { email?: Channel; push?: Channel; log?: (m: string) => void }) {}

  get channels() {
    return { email: !!this.o.email, push: !!this.o.push };
  }

  async notify(n: Notification): Promise<void> {
    const log = this.o.log ?? (() => {});
    log(`notify ${n.userId}: ${n.title}${n.body ? ` | ${n.body.replace(/\s+/g, " ").slice(0, 120)}` : ""}`);
    const sends: Promise<void>[] = [];
    if (n.channels.email && this.o.email) sends.push(this.o.email.send(n));
    if (n.channels.push && this.o.push) sends.push(this.o.push.send(n));
    for (const r of await Promise.allSettled(sends)) {
      if (r.status === "rejected") log(`notify failed: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
    }
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Email through Resend's HTTP API. */
export class ResendEmail implements Channel {
  constructor(
    private readonly o: {
      apiKey: string;
      from: string;
      /** The person's address. Until sign-in exists (Stage 16) this is one address from the settings. */
      to: (userId: string) => string | undefined;
      appUrl: string;
      fetch?: typeof fetch;
    },
  ) {}

  async send(n: Notification) {
    const to = this.o.to(n.userId);
    if (!to) return;
    const link = new URL(n.path, this.o.appUrl).toString();
    const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1c1c1c;max-width:560px">
<p style="font-size:17px;font-weight:600;margin:0 0 12px">${esc(n.title)}</p>
${n.body ? `<p style="margin:0 0 16px;white-space:pre-line">${esc(n.body)}</p>` : ""}
<p style="margin:0"><a href="${esc(link)}" style="color:#1d4ed8">Open the task</a></p></div>`;
    const res = await (this.o.fetch ?? fetch)("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${this.o.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.o.from, to: [to], subject: n.title, html, text: `${n.title}\n\n${n.body ? `${n.body}\n\n` : ""}${link}` }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`email: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** VAPID keys from the settings, or made once and kept in the data folder (readable only by the server's user). */
export function loadVapidKeys(env: NodeJS.ProcessEnv, dataDir: string): VapidKeys {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const file = path.join(dataDir, "vapid.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as VapidKeys;
  mkdirSync(dataDir, { recursive: true });
  const keys = generateVAPIDKeys();
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  chmodSync(file, 0o600);
  return keys;
}

type SendPush = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<unknown>;

/** Web push to every browser the person turned notifications on in. Subscriptions that are gone are removed. */
export class WebPush implements Channel {
  private readonly sendPush: SendPush;

  constructor(private readonly o: { store: PushStore; keys: VapidKeys; subject: string; send?: SendPush }) {
    this.sendPush =
      o.send ??
      ((sub, payload) => sendNotification(sub, payload, { TTL: 24 * 3600, vapidDetails: { subject: o.subject, publicKey: o.keys.publicKey, privateKey: o.keys.privateKey } }));
  }

  get publicKey() {
    return this.o.keys.publicKey;
  }

  async send(n: Notification) {
    const payload = JSON.stringify({ title: n.title, body: n.body, url: n.path, tag: n.path });
    await Promise.all(
      this.o.store.list(n.userId).map(async (sub) => {
        try {
          await this.sendPush(sub, payload);
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) this.o.store.remove(sub.endpoint);
          else throw err;
        }
      }),
    );
  }
}
