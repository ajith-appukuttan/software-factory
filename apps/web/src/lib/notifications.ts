import { api } from "./api";

export type PushState = "unsupported" | "blocked" | "off" | "on";

const supported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function registration() {
  return navigator.serviceWorker.register("/sw.js");
}

/** Whether this browser gets notifications from scheduled runs. */
export async function pushState(): Promise<PushState> {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const reg = await navigator.serviceWorker.getRegistration("/sw.js");
  return (await reg?.pushManager.getSubscription()) ? "on" : "off";
}

const keyBytes = (base64url: string) => {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Asks the browser for permission and subscribes it. Only call this from a click. */
export async function turnOnPush(): Promise<PushState> {
  if (!supported()) return "unsupported";
  if ((await Notification.requestPermission()) !== "granted") return Notification.permission === "denied" ? "blocked" : "off";
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const { publicKey } = await api.pushKey();
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  await api.savePush(sub.toJSON());
  return "on";
}

export async function turnOffPush(): Promise<PushState> {
  const reg = supported() ? await navigator.serviceWorker.getRegistration("/sw.js") : undefined;
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.removePush(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  }
  return pushState();
}

/**
 * When the tab is in the background and a task needs the person (an approval or a question), show a
 * notification, if they allowed notifications. Nothing is sent through the server for this.
 */
export async function notifyIfHidden(title: string, body: string, url: string) {
  if (!supported() || !document.hidden || Notification.permission !== "granted") return;
  const reg = (await navigator.serviceWorker.getRegistration("/sw.js")) ?? (await registration());
  await reg.showNotification(title, { body, tag: url, data: { url } });
}
