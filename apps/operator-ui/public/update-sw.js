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

async function takeOver() {
  // Only clients of the replaced worker need migration. Claim first-time visitors too, so
  // the next update reaches them even if they have never reloaded.
  const previous = await self.clients.matchAll({ type: 'window' });
  await self.clients.claim();
  await Promise.allSettled(
    previous.map(async (client) => {
      // Navigation needs the activated worker to serve index.html. Waiting for that
      // navigation inside activate would deadlock the worker.
      if (!(await handlesUpdates(client))) void client.navigate(client.url).catch(() => {});
    }),
  );
}

self.addEventListener('activate', (event) => event.waitUntil(takeOver()));
