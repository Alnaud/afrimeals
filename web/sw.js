// Afri Meals service worker: shows staff notifications even when the app is closed.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Afri Meals", {
    body: d.body || "",
    tag: d.tag,
    renotify: true,
    requireInteraction: true,
    icon: "images/icon-192.png",
    badge: "images/badge-96.png",
    vibrate: [300, 120, 300, 120, 300],
    data: { url: d.url || "staff.html" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "staff.html", self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const staff = wins.find((w) => w.url.includes("staff.html"));
    if (staff) { await staff.focus(); staff.navigate(url).catch(() => {}); return; }
    await self.clients.openWindow(url);
  })());
});
