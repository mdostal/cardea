// PANT-3561: no code on the computer Cardea runs on; anywhere else, and whenever it is unclear, the code.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { isThisComputer, ownerIn, type PeerOwner, peerOwner } from '../../../src/control/ui/this-computer.js';
import { withoutGetuid } from '../../support/without-getuid.js';
import { initialised, SESSION, uiServer } from './support.js';

const BODY = JSON.stringify({ this_computer: true });

async function listening(server: FastifyInstance): Promise<string> {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

const ask = (url: string, headers: Record<string, string> = {}) =>
  fetch(`${url}${SESSION}`, {
    method: 'POST',
    headers: { origin: url, 'content-type': 'application/json', ...headers },
    body: BODY,
  });

const request = (over: { host?: string; from?: string; headers?: Record<string, string> } = {}) =>
  ({
    headers: { host: over.host ?? '127.0.0.1:8752', ...over.headers },
    socket: { remoteAddress: over.from ?? '127.0.0.1' },
  }) as unknown as FastifyRequest;
const owned = (owner: PeerOwner) => async () => owner;

describe('opening the operator UI on this computer', () => {
  it('gives a session for every receptionist, and the token works', async () => {
    const url = await listening(uiServer(await initialised()));
    const answer = await ask(url);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { token: string; receptionists: string[]; scopes: string[] };
    expect([...body.receptionists].sort()).toEqual(['annex', 'studio']);
    expect(body.scopes).toEqual(['read', 'read_sensitive', 'write']);
    const status = await fetch(`${url}/api/v1/status`, { headers: { authorization: `Bearer ${body.token}` } });
    expect(status.status).toBe(200);
  });

  it('asks for a code when the setting says so or a proxy passed the request on', async () => {
    const home = await initialised();
    const strict = await listening(uiServer(home, { env: { CARDEA_UI_SIGN_IN: 'code' } }));
    expect(await (await ask(strict)).json()).toEqual({ code_needed: true });
    const url = await listening(uiServer(home));
    expect(await (await ask(url, { 'x-forwarded-for': '203.0.113.7' })).json()).toEqual({ code_needed: true });
  });

  it("refuses another site's page", async () => {
    const url = await listening(uiServer(await initialised()));
    expect((await ask(url, { origin: 'https://elsewhere.example.com' })).status).toBe(403);
    expect((await ask(url, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });

  it('is not trusted when the account cannot be checked (no process.getuid, as on Windows; PANT-3717)', async () => {
    const r = { ...request(), socket: { remoteAddress: '127.0.0.1', remotePort: 40000, localPort: 8752 } };
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      await withoutGetuid(async () => {
        expect(await peerOwner(r as unknown as FastifyRequest)).toBe('other');
        expect(await isThisComputer(r as unknown as FastifyRequest, {}, peerOwner)).toBe(false);
      });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('only a loopback address, name and account count', async () => {
    const yes = (r: FastifyRequest, owner: PeerOwner = 'same') => isThisComputer(r, {}, owned(owner));
    expect(await yes(request())).toBe(true);
    expect(await yes(request({ host: 'localhost:8752', from: '::ffff:127.0.0.1' }))).toBe(true);
    expect(await yes(request({ host: '[::1]:8752', from: '::1' }))).toBe(true);
    expect(await yes(request(), 'unknown')).toBe(true);
    expect(await yes(request(), 'other')).toBe(false);
    expect(await yes(request({ from: '192.0.2.4' }))).toBe(false);
    expect(await yes(request({ host: 'desk.home.example' }))).toBe(false);
    expect(await yes(request({ host: '127.0.0.1.example.com' }))).toBe(false);
    for (const name of [
      'forwarded',
      'via',
      'x-forwarded-host',
      'x-real-ip',
      'cf-connecting-ip',
      'tailscale-user-login',
    ])
      expect(await yes(request({ headers: { [name]: 'x' } })), name).toBe(false);
  });

  it("reads the owner of the browser's end of the connection", () => {
    const table = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:2230 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 1 1',
      '   1: 0100007F:C350 0100007F:2230 01 00000000:00000000 00:00000000 00000000    33        0 2 1',
      '   2: 0A00000A:C351 0A00000A:2230 01 00000000:00000000 00:00000000 00000000  1000        0 3 1',
    ].join('\n');
    expect(ownerIn(table, 50_000, 8752)).toBe(33);
    expect(ownerIn(table, 50_001, 8752)).toBeUndefined();
    expect(ownerIn('', 50_000, 8752)).toBeUndefined();
  });
});
