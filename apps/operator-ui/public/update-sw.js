// PANT-3554. Pages predating controllerchange handling need one navigation. Ask each window
// separately, since an updated page and a legacy page may be open together.
function handlesUpdates(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (answer) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(false), 3000);
    channel.port1.onmessage = () => finish(true);
    client.postMessage('cardea-update-check', [channel.port2]);
  });
}

// Only migrate from a shell that predates this file. Check before Workbox fills the
// precache (its keys include a revision query). On subsequent updates a slow or frozen
// window must never be mistaken for a legacy one.
let migrate = false;
self.addEventListener('install', (event) => {
  if (!self.registration.active) return;
  const script = new URL('update-sw.js', self.registration.scope);
  event.waitUntil(
    self.caches.match(script, { ignoreSearch: true }).then((previous) => {
      migrate = !previous;
    }),
  );
});

async function takeOver() {
  await self.clients.claim();
  if (!migrate) return;
  const previous = await self.clients.matchAll({ type: 'window' });
  await Promise.allSettled(
    previous.map(async (client) => {
      // Navigation needs the activated worker to serve index.html. Waiting for that
      // navigation inside activate would deadlock the worker.
      if (!(await handlesUpdates(client))) void client.navigate(client.url).catch(() => {});
    }),
  );
}

self.addEventListener('activate', (event) => event.waitUntil(takeOver()));
