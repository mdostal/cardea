// PANT-3702 (D140): whether a separate Cardea answers. The probe goes only to the listed loopback address, waits at
// most a second, follows no redirect and carries no token or cookie.
import { createServer as createHttp, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTcp, type Server, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import { answers, PROBE_TIMEOUT_MS } from '../../src/home/install-probe.js';
import { localAddress } from '../../src/home/installs-list.js';

async function listen(server: Server | ReturnType<typeof createHttp>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

const close = (server: { close(cb: () => void): unknown }) => new Promise<void>((resolve) => server.close(resolve));

it('says a Cardea that answers is running, whatever it answers, and follows no redirect', async () => {
  const seen: { url?: string; headers: IncomingHttpHeaders }[] = [];
  const elsewhere: string[] = [];
  const target = createHttp((req, res) => {
    elsewhere.push(req.url ?? '');
    res.end('ok');
  });
  const targetPort = await listen(target);
  const listed = createHttp((req, res) => {
    seen.push({ ...(req.url === undefined ? {} : { url: req.url }), headers: req.headers });
    res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/followed`, 'set-cookie': 'a=b' });
    res.end();
  });
  const port = await listen(listed);
  try {
    expect(await answers(localAddress(port))).toBe(true);
    expect(await answers(localAddress(port))).toBe(true);
    expect(elsewhere).toEqual([]);
    expect(seen).toHaveLength(2);
    for (const one of seen) {
      expect(one.url).toBe('/');
      expect(one.headers.authorization).toBeUndefined();
      expect(one.headers.cookie).toBeUndefined();
      expect(Object.keys(one.headers).sort()).toEqual(['connection', 'host']);
    }
  } finally {
    await close(listed);
    await close(target);
  }
});

it('says one that refuses, or does not answer within a second, is not running', async () => {
  const closed = createHttp();
  const closedPort = await listen(closed);
  await close(closed);
  expect(await answers(localAddress(closedPort))).toBe(false);

  const held: Socket[] = [];
  const silent = createTcp((socket) => {
    held.push(socket);
  });
  const silentPort = await listen(silent);
  try {
    const started = Date.now();
    expect(await answers(localAddress(silentPort))).toBe(false);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(PROBE_TIMEOUT_MS - 50);
    expect(took).toBeLessThan(PROBE_TIMEOUT_MS + 1000);
  } finally {
    for (const socket of held) socket.destroy();
    await close(silent);
  }
});

it('asks nothing of an address that is not a listed loopback one', async () => {
  for (const address of [
    'http://example.com/',
    'http://127.0.0.1:8762/x',
    'https://127.0.0.1:8762/',
    'http://localhost:8762/',
    'http://127.0.0.1:0/',
    'http://127.0.0.1:99999/',
  ])
    expect(await answers(address)).toBe(false);
});
