// Runs in the background, even when the chat is closed
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(clients.claim()));

self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil((async () => {
    const tabs = await clients.matchAll({ type: "window", includeUncontrolled: true });
    if (tabs.some(t => t.focused)) return;            // you're already looking at the chat
    await self.registration.showNotification(d.title || "New message", {
      body: d.body || "", tag: d.tag || "chat", renotify: true, icon: "/icon-192.png"
    });
  })());
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const tabs = await clients.matchAll({ type: "window", includeUncontrolled: true });
    if (tabs.length) return tabs[0].focus();
    return clients.openWindow("/");
  })());
});
