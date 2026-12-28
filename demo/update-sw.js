// Imported by the generated service worker (vite.config.ts, `workbox.importScripts`). A new version takes over at
// once (`skipWaiting`), and tells every open window. A window that answers looks after itself
// (`src/app/service-worker.ts`): it reloads, or offers to when it is in use. One that does not answer was opened by a
// version from before this, which would go on showing the old app after every reload, so it is opened again here.
const ANSWER_MS = 1500;

function answers(client) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => resolve(true);
    setTimeout(() => resolve(false), ANSWER_MS);
    client.postMessage({ type: 'cardea:updated' }, [port2]);
  });
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // Only windows an earlier version served: a first install finds none.
    self.clients.matchAll({ type: 'window' }).then((windows) =>
      Promise.all(
        windows.map(async (client) => {
          // Not awaited: the page loads through this worker, which serves it only once it is active.
          if (!(await answers(client))) client.navigate(client.url).catch(() => undefined);
        }),
      ),
    ),
  );
});
