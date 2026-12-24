/* global self, URL */
// Software Factory service worker: shows notifications (Stage 15). It caches nothing.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let data;
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: e.data ? e.data.text() : "Software Factory" };
  }
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  e.waitUntil(
    self.registration.showNotification(data.title || "Software Factory", {
      body: data.body || "",
      tag: data.tag || url,
      data: { url },
    }),
  );
});

// Clicking a notification opens its task, in an open tab if there is one.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin).href;
  e.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const tab = tabs.find((t) => new URL(t.url).origin === self.location.origin);
      if (tab) {
        await tab.focus();
        return tab.navigate(url);
      }
      return self.clients.openWindow(url);
    })(),
  );
});
