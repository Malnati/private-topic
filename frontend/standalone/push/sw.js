self.readerConfig={rpId:self.location.hostname};
/* global self, caches */
// Ignore even malformed payloads. Never forward message data or navigation targets.
self.addEventListener("install", (event) =>
  event.waitUntil(self.skipWaiting()),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      await caches.delete("notifications-push-settings-v1");
      if (self.readerConfig?.rpId)
        await Promise.all(
          (await caches.keys()).map((name) => caches.delete(name)),
        );
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("push", (event) =>
  event.waitUntil(
    self.registration.showNotification(
      self.readerConfig?.name ?? "Notifications Admin",
      {
        body: "🔔 Nova atividade. Abra o leitor protegido para conferir.",
        tag: "activity",
        icon: "/icon-192.png",
      },
    ),
  ),
);
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window" });
      const reader = windows.find(
        (client) => client.url === self.registration.scope,
      );
      return reader ? reader.focus() : self.clients.openWindow("/");
    })(),
  );
});
