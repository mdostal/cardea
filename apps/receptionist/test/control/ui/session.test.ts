// UI.29: the pairing exchange. A code buys one `ui` token, once; a wrong, a used and an expired code
// get the same answer; five wrong codes in a minute lock pairing and leave an audit row.
import { describe, expect, it } from 'vitest';
import { createPairing } from '../../../src/control/ui/pairing.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { UI_REMEMBER_MS, UI_SESSION_MS } from '../../../src/home/token.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { exchange, initialised, pair, uiServer } from './support.js';

async function auditKinds(home: HomePath): Promise<string[]> {
  const store = await openSystemStore(home);
  try {
    return (await store.listSystemAudit()).map((row) => row.kind);
  } finally {
    await store.close();
  }
}

describe('UI.29 POST /api/v1/ui/session', () => {
  it('code exchanges once', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const { code } = await pair(home, '--receptionist', 'studio');

    const before = Date.now();
    const first = await exchange(server, { code: code.toLowerCase(), device: 'Test phone' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.headers['set-cookie']).toBeUndefined();
    const body = first.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['expires_at', 'id', 'receptionists', 'scopes', 'token']);
    expect(body.scopes).toEqual(['read', 'read_sensitive', 'write']);
    expect(body.receptionists).toEqual(['studio']);
    const lifetime = Date.parse(String(body.expires_at)) - before;
    expect(lifetime).toBeGreaterThan(UI_SESSION_MS - 60_000);
    expect(lifetime).toBeLessThanOrEqual(UI_SESSION_MS + 60_000);

    // The token works on a bearer route.
    const status = await server.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { authorization: `Bearer ${String(body.token)}` },
    });
    expect(status.statusCode).toBe(200);

    expect((await exchange(server, { code })).statusCode).toBe(401);

    // Remember: thirty days instead of twelve hours.
    const again = await pair(home);
    const remembered = (await exchange(server, { code: again.code, remember: true })).json() as { expires_at: string };
    expect(Date.parse(remembered.expires_at) - Date.now()).toBeGreaterThan(UI_REMEMBER_MS - 60_000);
    expect(await auditKinds(home)).toEqual(expect.arrayContaining(['ui_session_created']));
  });

  it('wrong, used and expired codes look the same', async () => {
    const home = await initialised();
    const server = uiServer(home);

    const wrong = await exchange(server, { code: 'ABCD-EFGH' });

    const { code: used } = await pair(home);
    expect((await exchange(server, { code: used })).statusCode).toBe(200);
    const usedAgain = await exchange(server, { code: used });

    const expired = createPairing(home, { receptionists: ['studio'], name: null }, new Date(Date.now() - 31 * 60_000));
    const late = await exchange(server, { code: expired });

    for (const response of [wrong, usedAgain, late]) {
      expect(response.statusCode).toBe(401);
      expect(response.body).toBe(wrong.body);
      expect(response.headers['content-length']).toBe(wrong.headers['content-length']);
    }
    expect(wrong.json()).toEqual({
      error: {
        code: 'unauthorized',
        message:
          'That code did not work: it was used, it ran out, or a newer one replaced it. On the computer Cardea runs on, open Devices and press Add a device for a new one.',
      },
    });
  });

  it('attempts are rate limited', async () => {
    const home = await initialised();
    let now = Date.now();
    const server = uiServer(home, { clock: () => now });
    const { code } = await pair(home);

    const answers: number[] = [];
    for (let i = 0; i < 5; i++) answers.push((await exchange(server, { code: 'WXYZ-2345' })).statusCode);
    expect(answers).toEqual([401, 401, 401, 401, 429]);

    // Locked: even the right code is refused, and it is not used up.
    const locked = await exchange(server, { code });
    expect(locked.statusCode).toBe(429);
    expect(locked.json()).toEqual({
      error: {
        code: 'rate_limited',
        message:
          'Too many attempts. Wait a minute. Then, on the computer Cardea runs on, open Devices and press Add a device for a new code.',
      },
    });
    expect((await auditKinds(home)).filter((kind) => kind === 'ui_pairing_locked')).toHaveLength(1);

    now += 61_000;
    expect((await exchange(server, { code })).statusCode).toBe(200);

    // A burst of requests of any kind is capped too.
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await exchange(server, { nonsense: true })).statusCode);
    expect(statuses.slice(0, 29).every((s) => s === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});
