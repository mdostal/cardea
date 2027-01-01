// Security regression tests for the shared page (door) covering device revocation, WebSocket pending-slot limits,
// hanging /api/v1/ui/here timeouts, WS burst overflow, renewSoon() session pinning, non-stream concurrency & body
// timeouts, backward clock jumps, Google route handling, response header hardening, duplicate Sec-Fetch-Site,
// upgrade logging & watch pruning, and constant-time token comparison.
import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo, createConnection } from 'node:net';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { createPairing } from '../../src/control/ui/pairing.js';
import { createCompanies } from '../../src/door/companies.js';
import { MOST_IN_FLIGHT } from '../../src/door/server.js';
import { revokeUiSession } from '../../src/home/token.js';
import { onCleanup } from '../store/fixtures.js';
import { ask, company, door, doorStore, join2, readUntil, send, signIn, socket } from './support.js';

const STATUS = '/api/v1/status';

function rawHttp(port: number, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const conn = createConnection({ host: '127.0.0.1', port }, () => conn.write(raw));
    const chunks: Buffer[] = [];
    conn.on('data', (chunk) => chunks.push(chunk));
    conn.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    conn.on('error', reject);
    setTimeout(() => {
      conn.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }, 1000).unref();
  });
}

async function fakeCompanyServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ origin: string; port: number; server: ReturnType<typeof createHttpServer>; close: () => Promise<void> }> {
  const server = createHttpServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  onCleanup(close);
  return { origin: `http://127.0.0.1:${port}`, port, server, close };
}

describe('door security regressions', () => {
  it('#2: company-side device removal immediately closes open streams and WebSockets for that company only', async () => {
    const [one, two] = [await company('sec2-one', 'Marigold'), await company('sec2-two', 'Juniper')];
    const store = doorStore();
    const c1 = await join2(store, one);
    const c2 = await join2(store, two);
    const gate = await door(store);
    const { token, id } = await signIn(gate);

    const stream1 = await send(gate.url, `/ui/c/${c1.tag}/api/v1/events/stream?slug=studio`, { token });
    const stream2 = await send(gate.url, `/ui/c/${c2.tag}/api/v1/events/stream?slug=studio`, { token });
    const talk1 = await socket(gate.url, `/ui/c/${c1.tag}/api/v1/ui/voice`);
    talk1.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => talk1.notices.length).toBe(1);

    // Revoke on Company 1 only.
    revokeUiSession(one.home, id.replace('dev_', 'ui_'));

    // Next HTTP call to Company 1 surfaces company_removed_device and immediately tears down open stream & WS.
    const started = performance.now();
    const res = await ask(gate.url, `/ui/c/${c1.tag}${STATUS}`, { token });
    expect(res.status).toBe(403);
    expect(res.json().error.code).toBe('company_removed_device');

    await expect(readUntil(stream1, () => false)).rejects.toThrow(/aborted|premature|closed/i);
    await expect(talk1.closed).resolves.toBeTypeOf('number');
    expect(performance.now() - started).toBeLessThan(1000);

    // Company 2 remains completely unaffected.
    expect((await ask(gate.url, `/ui/c/${c2.tag}${STATUS}`, { token })).status).toBe(200);
    stream2.destroy();
  });

  it('#3: unknown company tags return 404 before WS upgrade and per-IP cap limits silent pending sockets', async () => {
    const one = await company('sec3-one', 'Marigold');
    const store = doorStore();
    const c1 = await join2(store, one);
    const gate = await door(store, { helloMs: 10_000, mostUnknownPerIp: 4 });
    const { token } = await signIn(gate);

    // 70 upgrade attempts to an unknown company tag must fail with 404 before handleUpgrade and consume 0 slots.
    const unknownAttempts = await Promise.allSettled(
      Array.from({ length: 70 }, () => socket(gate.url, '/ui/c/zzzzzzzzzzzz/api/v1/ui/voice')),
    );
    expect(unknownAttempts.every((r) => r.status === 'rejected' && String(r.reason).includes('404'))).toBe(true);

    // Signed-in user can still connect cleanly.
    const ok = await socket(gate.url, `/ui/c/${c1.tag}/api/v1/ui/voice`);
    ok.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => ok.notices).toEqual([{ t: 'session', id: 'talk-Marigold' }]);
    ok.ws.close();
    await ok.closed;

    // Opening 4 silent sockets from one IP hits the per-IP cap (5th gets 503), freeing once closed.
    const silent = await Promise.all(
      Array.from({ length: 4 }, () => socket(gate.url, `/ui/c/${c1.tag}/api/v1/ui/voice`)),
    );
    await expect(socket(gate.url, `/ui/c/${c1.tag}/api/v1/ui/voice`)).rejects.toThrow('503');
    for (const s of silent) s.ws.terminate();
    await Promise.all(silent.map((s) => s.closed));
    const after = await socket(gate.url, `/ui/c/${c1.tag}/api/v1/ui/voice`);
    after.ws.close();
    await after.closed;
  });

  it('#4: hanging POST /api/v1/ui/here times out and aborts cleanly when the client disconnects', async () => {
    let activeHere = 0;
    const fake = await fakeCompanyServer((req, res) => {
      if (req.url === '/api/v1/door/session') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            token: 'tok_hang_1',
            id: 'ui_0123456789abcdef',
            expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          }),
        );
        return;
      }
      if (req.url === '/api/v1/ui/here') {
        activeHere++;
        res.on('close', () => {
          activeHere--;
        });
        return; // hang intentionally
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });

    const store = doorStore();
    const added = store.addCompany({
      name: 'Hanging Co',
      folder: '/nonexistent/sec4',
      address: fake.origin,
      key: randomBytes(32).toString('base64url'),
    });
    if (added === undefined) throw new Error('expected company');
    const gate = await door(store);
    const { token } = await signIn(gate);

    // Client disconnects during hanging /api/v1/ui/here -> upstream request is aborted promptly (0 leaked sockets).
    const client = await socket(gate.url, `/ui/c/${added.tag}/api/v1/ui/voice`);
    client.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => activeHere).toBe(1);
    client.ws.terminate();
    await client.closed;
    await expect.poll(() => activeHere, { timeout: 2000 }).toBe(0);

    // Client waits for hanging /api/v1/ui/here -> fails with 1011 within ASK_MS (~3s), not indefinitely.
    const waiter = await socket(gate.url, `/ui/c/${added.tag}/api/v1/ui/voice`);
    const started = performance.now();
    waiter.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    expect(await waiter.closed).toBe(1011);
    expect(performance.now() - started).toBeLessThan(5000);
    await expect.poll(() => activeHere, { timeout: 2000 }).toBe(0);
  });

  it('#5: WebSocket burst (>64 frames while paused in connect()) closes promptly without opening upstream WS', async () => {
    let upstreamUpgrades = 0;
    let releaseHere: (() => void) | undefined;
    const fake = await fakeCompanyServer((req, res) => {
      if (req.url === '/api/v1/door/session') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            token: 'tok_burst_1',
            id: 'ui_0123456789abcdef',
            expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          }),
        );
        return;
      }
      if (req.url === '/api/v1/ui/here') {
        releaseHere = () => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"state":"elsewhere"}');
          }
        };
        return;
      }
      res.writeHead(200);
      res.end('{}');
    });
    const wss = new WebSocketServer({ noServer: true });
    fake.server.on('upgrade', (req, sock, head) => {
      upstreamUpgrades++;
      wss.handleUpgrade(req, sock, head, (ws) => ws.close());
    });

    const store = doorStore();
    const added = store.addCompany({
      name: 'Burst Co',
      folder: '/nonexistent/sec5',
      address: fake.origin,
      key: randomBytes(32).toString('base64url'),
    });
    if (added === undefined) throw new Error('expected company');
    const gate = await door(store);
    const { token } = await signIn(gate);

    const burst = await socket(gate.url, `/ui/c/${added.tag}/api/v1/ui/voice`);
    const started = performance.now();
    // Cork the client socket so hello + 70 frames arrive in one TCP read and overflow `waiting` (>64) while paused.
    const rawSock = (burst.ws as unknown as { _socket: { cork(): void; uncork(): void } })._socket;
    rawSock.cork();
    burst.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    for (let i = 0; i < 70; i++) burst.ws.send(Buffer.alloc(16, 1));
    rawSock.uncork();

    const code = await burst.closed;
    expect(code).toBe(1008);
    expect(performance.now() - started).toBeLessThan(2000);
    releaseHere?.();
    await new Promise((r) => setTimeout(r, 150));
    expect(upstreamUpgrades).toBe(0);
    wss.close();
  });

  it('#6: renewSoon() skips pinned company sessions while a WebSocket handshake or large POST is in flight', async () => {
    const now = Date.now();
    let seqA = 0;
    let activeTokenA = '';
    let wsSawToken = '';
    let largePostStatus = 0;
    let releaseHere!: () => void;
    let hereReady!: () => void;
    const hereArrived = new Promise<void>((r) => {
      hereReady = r;
    });

    const fakeA = await fakeCompanyServer((req, res) => {
      if (req.url === '/api/v1/door/session') {
        seqA++;
        activeTokenA = `tokA_${seqA}`;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            token: activeTokenA,
            id: 'ui_0123456789abcdef',
            expires_at: new Date(now + 1000).toISOString(), // within 7-day RENEW_MS
          }),
        );
        return;
      }
      if (req.url === '/api/v1/ui/here') {
        hereReady();
        releaseHere = () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"state":"elsewhere"}');
        };
        return;
      }
      if (req.url === '/api/v1/operations/knowledge.list') {
        req.resume();
        req.on('end', () => {
          const ok = req.headers.authorization === `Bearer ${activeTokenA}`;
          largePostStatus = ok ? 200 : 401;
          res.writeHead(largePostStatus, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok }));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const wssA = new WebSocketServer({ noServer: true });
    fakeA.server.on('upgrade', (req, sock, head) => {
      wssA.handleUpgrade(req, sock, head, (ws) => {
        ws.on('message', (data) => {
          const msg = JSON.parse(String(data)) as { token: string };
          wsSawToken = msg.token;
          if (msg.token === activeTokenA) ws.send(JSON.stringify({ t: 'session', id: 'ok' }));
          else {
            ws.send(JSON.stringify({ t: 'refused' }));
            ws.close(1008);
          }
        });
      });
    });

    const fakeB = await fakeCompanyServer((req, res) => {
      if (req.url === '/api/v1/door/session') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            token: 'tokB_1',
            id: 'ui_0123456789abcdef',
            expires_at: new Date(now + 30 * 86_400_000).toISOString(),
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });

    const store = doorStore(() => now);
    const cA = store.addCompany({
      name: 'Co A',
      folder: '/nonexistent/sec6-a',
      address: fakeA.origin,
      key: randomBytes(32).toString('base64url'),
    });
    const cB = store.addCompany({
      name: 'Co B',
      folder: '/nonexistent/sec6-b',
      address: fakeB.origin,
      key: randomBytes(32).toString('base64url'),
    });
    if (!cA || !cB) throw new Error('expected companies');
    const gate = await door(store, { clock: () => now, watchMs: 3_600_000 });
    const { token } = await signIn(gate, 'Phone', true, new Date(now));

    // Seed session in B first, then A (whose expires_at is within RENEW_MS) so A starts at tokA_1.
    expect((await ask(gate.url, `/ui/c/${cB.tag}${STATUS}`, { token })).status).toBe(200);
    expect((await ask(gate.url, `/ui/c/${cA.tag}${STATUS}`, { token })).status).toBe(200);
    expect(activeTokenA).toBe('tokA_1');

    // Start WS to A; pause at /api/v1/ui/here; hit B to trigger renewSoon() -> must NOT rotate tokA_1!
    const ws = await socket(gate.url, `/ui/c/${cA.tag}/api/v1/ui/voice`);
    ws.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await hereArrived;
    expect((await ask(gate.url, `/ui/c/${cB.tag}${STATUS}`, { token })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    releaseHere();
    await expect.poll(() => ws.notices).toEqual([{ t: 'session', id: 'ok' }]);
    expect(wsSawToken).toBe('tokA_1');
    expect(activeTokenA).toBe('tokA_1');
    ws.ws.close();
    await ws.closed;

    // Also verify large POST (>256 KB) pins Company A against renewSoon() from Company B.
    const here2 = new Promise<void>((r) => {
      hereReady = r;
    });
    const bigReq = ask(gate.url, `/ui/c/${cA.tag}/api/v1/operations/knowledge.list`, {
      token,
      raw: Buffer.alloc(300 * 1024, 0x61),
    });
    await here2;
    expect((await ask(gate.url, `/ui/c/${cB.tag}${STATUS}`, { token })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    releaseHere();
    const bigRes = await bigReq;
    expect(bigRes.status).toBe(200);
    expect(largePostStatus).toBe(200);
    wssA.close();
  });

  it('#6b: renewSoon() does not rotate a real company session while a voice WS stays open past recheck', async () => {
    let now = Date.now();
    const [one, two] = [await company('sec6b-one', 'Marigold'), await company('sec6b-two', 'Juniper')];
    const store = doorStore(() => now);
    const c1 = await join2(store, one);
    const c2 = await join2(store, two);
    const gate = await door(store, { clock: () => now, watchMs: 3_600_000 });
    const { token } = await signIn(gate, 'Phone', true, new Date(now));

    const talk = await socket(gate.url, `/ui/c/${c1.tag}/api/v1/ui/voice`);
    talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
    await expect.poll(() => talk.notices.length).toBe(1);
    const opensBefore = one.seen.filter(({ url }) => url === '/api/v1/door/session').length;

    // Advance wall clock into the 7-day RENEW_MS window and hit Company 2 so renewSoon() runs.
    now += 25 * 86_400_000;
    expect((await ask(gate.url, `/ui/c/${c2.tag}${STATUS}`, { token })).status).toBe(200);
    // Wait past voice-route's 1 s periodic session recheck: the live call must stay open without rotation.
    await new Promise((r) => setTimeout(r, 1250));
    expect(talk.ws.readyState).toBe(1);
    expect(talk.notices).toHaveLength(1);
    expect(one.seen.filter(({ url }) => url === '/api/v1/door/session').length).toBe(opensBefore);

    // Once the WS closes, the pin is released and renewSoon() rotates cleanly on the next request.
    talk.ws.close();
    await talk.closed;
    expect((await ask(gate.url, `/ui/c/${c2.tag}${STATUS}`, { token })).status).toBe(200);
    await expect
      .poll(() => one.seen.filter(({ url }) => url === '/api/v1/door/session').length)
      .toBeGreaterThan(opensBefore);
  });

  it('#7: caps concurrent non-stream POSTs per device and times out slowloris wholeBody() with 408', async () => {
    const one = await company('sec7-one', 'Marigold');
    const store = doorStore();
    const c1 = await join2(store, one);
    const gate = await door(store, { bodyTimeoutMs: 250 });
    const { token } = await signIn(gate);
    const port = Number(new URL(gate.url).port);

    // Slowloris single POST that sends headers + 1 byte and stalls -> 408 request_timeout within ~250 ms.
    const slowRes = await rawHttp(
      port,
      `POST /ui/c/${c1.tag}/api/v1/operations/receptionist.list HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{`,
    );
    expect(slowRes.split('\r\n')[0]).toContain('408');

    // Open MOST_IN_FLIGHT stalled POSTs -> the next concurrent non-stream POST gets 429 rate_limited.
    const slowGate = await door(store, { bodyTimeoutMs: 5000 });
    const slowPort = Number(new URL(slowGate.url).port);
    const conns = Array.from({ length: MOST_IN_FLIGHT }, () => {
      const conn = createConnection({ host: '127.0.0.1', port: slowPort }, () => {
        conn.write(
          `POST /ui/c/${c1.tag}/api/v1/operations/receptionist.list HTTP/1.1\r\nHost: 127.0.0.1:${slowPort}\r\nOrigin: http://127.0.0.1:${slowPort}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`,
        );
      });
      conn.on('error', () => undefined);
      return conn;
    });
    await new Promise((r) => setTimeout(r, 150));
    const over = await ask(slowGate.url, `/ui/c/${c1.tag}/api/v1/operations/receptionist.list`, {
      token,
      body: {},
    });
    expect(over.status).toBe(429);
    for (const c of conns) c.destroy();
  });

  it('#8: backward wall-clock jump does not pin company_down or rate-limit lockouts', async () => {
    let now = Date.now();
    const one = await company('sec8-one', 'Marigold');
    const store = doorStore(() => now);
    const c1 = await join2(store, one);
    const gate = await door(store, { clock: () => now, watchMs: 3_600_000 });
    const { token } = await signIn(gate, 'Phone', true, new Date(now));

    await one.stop();
    expect((await ask(gate.url, `/ui/c/${c1.tag}/health`, { token })).status).toBe(503);
    await one.start();
    now -= 3_600_000;
    now += 5000;
    expect((await ask(gate.url, `/ui/c/${c1.tag}/health`, { token })).status).toBe(200);

    const goodCode = createPairing(store.folder, { receptionists: [], name: null }, new Date(now));
    for (let i = 0; i < 5; i++) {
      await ask(gate.url, '/door/v1/session', { body: { code: 'AAAA-BBBB' } });
    }
    now -= 3_600_000;
    now += 120_000;
    expect((await ask(gate.url, '/door/v1/session', { body: { code: goodCode } })).status).toBe(200);
  });

  it('#9: POST /api/v1/ui/google passes read-only status through door while refusing consent actions and return route', async () => {
    const one = await company('sec9-one', 'Marigold');
    const store = doorStore();
    const c1 = await join2(store, one);
    const gate = await door(store);
    const { token } = await signIn(gate);

    const view = await ask(gate.url, `/ui/c/${c1.tag}/api/v1/ui/google`, { token, body: {} });
    expect(view.status).toBe(200);
    expect(view.json()).toMatchObject({
      ready: false,
      redirect_uri: null,
      register: expect.stringContaining('own page'),
    });

    for (const payload of [{ connect: ['studio'] }, { transcripts: ['studio'] }, { transcripts_auto: true }]) {
      const refused = await ask(gate.url, `/ui/c/${c1.tag}/api/v1/ui/google`, { token, body: payload });
      expect(refused.status, JSON.stringify(payload)).toBe(403);
      expect(refused.json().error.code).toBe('not_through_door');
    }

    const ret = await ask(gate.url, `/ui/c/${c1.tag}/api/v1/ui/google/return`, { token });
    expect(ret.status).toBe(403);
    expect(ret.json().error.code).toBe('not_through_door');
  });

  it('#10: upstream company headers cannot overwrite door security headers and mid-401 reset does not throw', async () => {
    let attempts = 0;
    const fake = await fakeCompanyServer((req, res) => {
      if (req.url === '/api/v1/door/session') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            token: `tok_${++attempts}`,
            id: 'ui_0123456789abcdef',
            expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          }),
        );
        return;
      }
      if (req.url === '/api/v1/status' && attempts === 1) {
        // Send 401 headers with huge Content-Length and reset TCP mid-body.
        res.writeHead(401, { 'content-type': 'application/json', 'content-length': '10000' });
        res.write('{"error":"unauth"');
        setTimeout(() => res.socket?.resetAndDestroy(), 10);
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-content-type-options': 'evil',
        'referrer-policy': 'unsafe-url',
      });
      res.end('{"ok":true}');
    });

    const store = doorStore();
    const added = store.addCompany({
      name: 'Header Co',
      folder: '/nonexistent/sec10',
      address: fake.origin,
      key: randomBytes(32).toString('base64url'),
    });
    if (added === undefined) throw new Error('expected company');
    const gate = await door(store);
    const { token } = await signIn(gate);

    const res = await ask(gate.url, `/ui/c/${added.tag}${STATUS}`, { token });
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('#11: duplicate Sec-Fetch-Site headers containing cross-site are rejected on GET and /ui/', async () => {
    const one = await company('sec11-one', 'Marigold');
    const store = doorStore();
    const c1 = await join2(store, one);
    const gate = await door(store);
    const { token } = await signIn(gate);
    const port = Number(new URL(gate.url).port);

    const statusRes = await rawHttp(
      port,
      `GET /ui/c/${c1.tag}${STATUS} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n`,
    );
    expect(statusRes.split('\r\n')[0]).toContain('403');

    const uiRes = await rawHttp(
      port,
      `GET /ui/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nSec-Fetch-Site: same-origin, cross-site\r\nConnection: close\r\n\r\n`,
    );
    expect(uiRes.split('\r\n')[0]).toContain('403');
  });

  it('#13: WS upgrade logs actual method/status and watch prunes cached sessions for vanished devices', async () => {
    const one = await company('sec13-one', 'Marigold');
    const store = doorStore();
    const c1 = await join2(store, one);
    const companies = createCompanies(store);
    const gate = await door(store, { companies, watchMs: 50 });
    const { token, id } = await signIn(gate);
    const port = Number(new URL(gate.url).port);

    const postUpg = await rawHttp(
      port,
      `POST /ui/c/${c1.tag}/api/v1/ui/voice HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
    );
    expect(postUpg.split('\r\n')[0]).toContain('405');

    const badUpg = await rawHttp(
      port,
      `GET /ui/c/${c1.tag}/api/v1/ui/voice HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
    expect(badUpg.split('\r\n')[0]).toContain('400');

    const badKeyUpg = await rawHttp(
      port,
      `GET /ui/c/${c1.tag}/api/v1/ui/voice HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: bogus\r\n\r\n`,
    );
    expect(badKeyUpg.split('\r\n')[0]).toContain('400');

    const logs = gate
      .log()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { msg?: string; method?: string; statusCode?: number })
      .filter((entry) => entry.msg === 'socket asked for');
    expect(logs).toContainEqual(expect.objectContaining({ method: 'POST', statusCode: 405 }));
    expect(logs.filter((entry) => entry.method === 'GET' && entry.statusCode === 400)).toHaveLength(2);
    expect(logs.some((entry) => entry.statusCode === 101)).toBe(false);

    // Cache a company session, remove the device externally, wait for watch(), then check session was pruned.
    expect((await ask(gate.url, `/ui/c/${c1.tag}${STATUS}`, { token })).status).toBe(200);
    const openedBefore = one.seen.filter(({ url }) => url === '/api/v1/door/session').length;
    doorStore().removeDevice(id);
    await new Promise((r) => setTimeout(r, 150));
    // Re-asking companies.session for that device id must try to open a new session (not return a stale cached one).
    await expect(
      companies.session(c1, {
        id,
        hash: '0'.repeat(64),
        label: 'Test phone',
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
        remember: true,
        installed: false,
      }),
    ).rejects.toThrow();
    expect(one.seen.filter(({ url }) => url === '/api/v1/door/session').length).toBeGreaterThan(openedBefore);
  });

  it('#14: store.signedIn matches tokens with constant-time hash comparison and rejects near-matches', () => {
    const store = doorStore();
    const { token, device } = store.addDevice({ label: 'Laptop', remember: true, installed: false });
    expect(store.signedIn(token)?.id).toBe(device.id);
    expect(store.signedIn(`${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`)).toBeUndefined();
    expect(store.signedIn('')).toBeUndefined();
    expect(store.signedIn(`${token}extra`)).toBeUndefined();
  });
});
