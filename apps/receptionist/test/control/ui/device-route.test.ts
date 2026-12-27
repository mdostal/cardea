// PANT-3603 (D135): "Add a device" on the computer Cardea runs on gives a one-time code for another device. A session
// on another device, the operator token, another site's page or a proxied request never gets one.
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import type { HomePath } from '../../../src/home/resolve.js';
import { OPERATOR_PROVIDER_KEY, OPERATOR_URL_KEY } from '../../../src/operator-address/port.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, operatorTokenOf, pair, signIn, uiServer } from './support.js';

const ORIGIN = 'https://cardea-host.example.test';

async function setAddress(home: HomePath): Promise<void> {
  const store = await openSystemStore(home);
  try {
    await store.setInstallSetting(OPERATOR_PROVIDER_KEY, 'tailscale', { surface: 'cli' });
    await store.setInstallSetting(OPERATOR_URL_KEY, ORIGIN, { surface: 'cli' });
  } finally {
    await store.close();
  }
}

async function listening(server: FastifyInstance): Promise<string> {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

/** Presses "Add a device" over a real connection, which is what says whether it is this computer. */
const add = (url: string, bearer: string, headers: Record<string, string> = {}, payload: object = {}) =>
  fetch(`${url}/api/v1/ui/device`, {
    method: 'POST',
    headers: { origin: url, 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...headers },
    body: JSON.stringify(payload),
  });

it('gives a code that signs one other device in, for the same receptionists', async () => {
  const home = await initialised();
  await setAddress(home);
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log });
  const { code: first } = await pair(home, '--receptionist', 'annex');
  const partial = (await exchange(app, { code: first })).json().token as string;

  const res = await add(await listening(app), partial);
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  const body = (await res.json()) as { state: string; code: string; minutes: number; address: string; qr: string[] };
  expect(body).toMatchObject({ state: 'ready', minutes: 30, address: `${ORIGIN}/ui/` });
  expect(body.qr.length).toBeGreaterThan(20);
  expect(body.qr.every((row) => row.length === body.qr.length && /^[01]+$/.test(row))).toBe(true);
  expect(lines.join('')).not.toContain(body.code);

  const signed = await exchange(app, { code: body.code, device: 'Phone' });
  expect(signed.statusCode).toBe(200);
  expect(signed.json().receptionists).toEqual(['annex']);
  expect((await exchange(app, { code: body.code })).statusCode).toBe(401);
});

it('makes no code when no other device could open the page', async () => {
  const home = await initialised();
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  expect(await (await add(await listening(app), token)).json()).toEqual({ state: 'no_address' });
});

it('gives no code to another device, a proxied request, the operator token or another site', async () => {
  const home = await initialised();
  await setAddress(home);
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  const url = await listening(app);
  // What reaches Cardea through a tunnel or proxy is another device.
  expect(await (await add(url, token, { 'x-forwarded-for': '203.0.113.7' })).json()).toEqual({ state: 'elsewhere' });
  const strict = await listening(uiServer(home, { env: { CARDEA_UI_SIGN_IN: 'code' } }));
  expect(await (await add(strict, token)).json()).toEqual({ state: 'elsewhere' });

  expect((await add(url, operatorTokenOf(home))).status).toBe(403);
  expect((await add(url, token, { origin: 'https://elsewhere.example.com' })).status).toBe(403);
  expect((await add(url, token, {}, { receptionists: ['studio'] })).status).toBe(400);
});

// PANT-3650: a browser on this computer that signed in before a receptionist was made is brought up to date.
it('completes a session on this computer, and none on another device or when a code is always asked', async () => {
  const home = await initialised();
  const app = uiServer(home);
  const { code } = await pair(home, '--receptionist', 'annex');
  const token = (await exchange(app, { code })).json().token as string;
  const url = await listening(app);
  const here = (at: string, headers: Record<string, string> = {}, bearer = token) =>
    fetch(`${at}/api/v1/ui/here`, {
      method: 'POST',
      headers: { origin: at, 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...headers },
      body: '{}',
    });
  // `update.pending` concerns the whole install: refused until the session reaches all of it.
  const whole = async () =>
    (
      await fetch(`${url}/api/v1/operations/update.pending`, {
        method: 'POST',
        headers: { origin: url, 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: '{}',
      })
    ).status;
  expect(await whole()).toBe(403);
  expect(await (await here(url, { 'x-forwarded-for': '203.0.113.7' })).json()).toEqual({ state: 'elsewhere' });
  const strict = await listening(uiServer(home, { env: { CARDEA_UI_SIGN_IN: 'code' } }));
  expect(await (await here(strict)).json()).toEqual({ state: 'elsewhere' });
  expect((await here(url, { origin: 'https://elsewhere.example.com' })).status).toBe(403);
  expect((await here(url, {}, operatorTokenOf(home))).status).toBe(403);
  expect(await whole()).toBe(403);
  expect(await (await here(url)).json()).toEqual({ state: 'completed' });
  expect(await whole()).toBe(200);
  expect(await (await here(url)).json()).toEqual({ state: 'complete' });
});
