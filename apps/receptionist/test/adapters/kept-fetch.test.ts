// PANT-4120: the second turn of a call uses the connection of the first, however long the caller spoke. A local server.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { keptFetch } from '../../src/adapters/kept-fetch.js';

afterEach(() => void vi.unstubAllGlobals());

it('keeps the connection open past the four seconds Node waits', async () => {
  const sockets = new Set<unknown>();
  const server = createServer((req, res) => {
    sockets.add(req.socket);
    res.end('ok');
  });
  server.keepAliveTimeout = 20_000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    // Node makes its dispatcher with the first request of the process.
    await (await fetch(url)).text();
    sockets.clear();
    await (await keptFetch(url)).text();
    await new Promise((resolve) => setTimeout(resolve, 4600));
    await (await keptFetch(url)).text();
    expect(sockets.size).toBe(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 15_000);

it('asks whatever `fetch` is at that moment', async () => {
  const played = vi.fn(async () => new Response('played'));
  vi.stubGlobal('fetch', played);
  expect(await (await keptFetch('http://127.0.0.1:1/')).text()).toBe('played');
  expect(played).toHaveBeenCalledOnce();
});
