// UI.33: the pairing exchange takes requests from a page of this listener only. The Host must be a
// name the listener answers to (so DNS rebinding fails), the Origin must be that same host, a
// `Sec-Fetch-Site` other than same-origin is refused, and a form or text post (no CORS preflight) is
// refused before the body is read.
import { describe, expect, it } from 'vitest';
import { allowedHostsFrom } from '../../../src/control/guards.js';
import { exchange, HOST, initialised, ORIGIN, pair, uiServer } from './support.js';

const JSON_TYPE = { 'content-type': 'application/json' };

describe('UI.33 same origin', () => {
  it('same origin only', async () => {
    const home = await initialised();
    const server = uiServer(home, { env: { CARDEA_UI_HOSTS: 'cardea.example.com' } });
    const { code } = await pair(home);

    const refused: [string, Record<string, string>, number][] = [
      ['no origin', { host: HOST, ...JSON_TYPE }, 403],
      ['another origin', { host: HOST, origin: 'http://attacker.example.com', ...JSON_TYPE }, 403],
      ['null origin', { host: HOST, origin: 'null', ...JSON_TYPE }, 403],
      ['other port', { host: HOST, origin: 'http://127.0.0.1:9999', ...JSON_TYPE }, 403],
      [
        'rebound name',
        { host: 'attacker.example.com:8752', origin: 'http://attacker.example.com:8752', ...JSON_TYPE },
        403,
      ],
      ['cross-site fetch', { host: HOST, origin: ORIGIN, 'sec-fetch-site': 'cross-site', ...JSON_TYPE }, 403],
      ['form post', { host: HOST, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, 415],
      ['text post', { host: HOST, origin: ORIGIN, 'content-type': 'text/plain' }, 415],
    ];
    for (const [what, headers, status] of refused) {
      const response = await exchange(server, { code }, headers);
      expect(response.statusCode, what).toBe(status);
      expect(response.body, what).not.toContain('token');
    }

    // None of them used the code up: the listener's own page signs in with it.
    const own = await exchange(
      server,
      { code },
      { host: HOST, origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...JSON_TYPE },
    );
    expect(own.statusCode).toBe(200);

    // A name the operator listed in CARDEA_UI_HOSTS counts as this listener's own, over https too.
    const second = await pair(home);
    const named = await exchange(
      server,
      { code: second.code },
      {
        host: 'cardea.example.com',
        origin: 'https://cardea.example.com',
        ...JSON_TYPE,
      },
    );
    expect(named.statusCode).toBe(200);
    expect(allowedHostsFrom({ CARDEA_UI_HOSTS: ' A.example.com, ,b.example.com ' })).toEqual([
      'a.example.com',
      'b.example.com',
    ]);
  });
});
