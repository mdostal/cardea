// Imported by the generated service worker (vite.config.ts, `workbox.importScripts`). Where a page
// cannot construct a notification itself (Chrome on Android), the page asks the service worker to
// show it; a click brings Cardea to the front on the live panel. Nothing here caches or fetches.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows[0];
      if (!open) return self.clients.openWindow(self.registration.scope);
      open.postMessage({ type: 'cardea:open-live' });
      return open.focus();
    }),
  );
});
