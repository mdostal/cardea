// UI.30: with the operator UI mounted, the routes that take no bearer token are exactly `/health`
// (F3a's liveness probe), the UI shell, the pairing exchange, the Talk page voice socket (which
// checks the browser session in its first message) and the Google Meet panel (which checks its own pass), each listed with its reason. Every
// other route answers 401 without the header, and a token in a query string or a cookie does not count.
import { describe, expect, it } from 'vitest';
import { openOperatorRoutes, operatorRoutes } from '../../../src/http/operator.js';
import { operations } from '../../../src/operations/index.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './support.js';

/** A concrete path for a route pattern. */
function pathOf(url: string): string {
  return url.replace('*', 'devices');
}

describe('UI.30 route inventory', () => {
  it("bearer-less routes are exactly the shell, the pairing exchange and Google's consent answer", async () => {
    const home = await initialised();
    const server = uiServer(home);
    await server.ready();

    const open = openOperatorRoutes(server);
    expect(open.map((route) => route.url).sort()).toEqual([
      '/',
      '/api/v1/door/hello',
      '/api/v1/door/session',
      '/api/v1/door/session/end',
      '/api/v1/panel/ask',
      '/api/v1/panel/code',
      '/api/v1/panel/meeting',
      '/api/v1/panel/notes',
      '/api/v1/panel/pass',
      '/api/v1/panel/stop',
      '/api/v1/ui/dictation',
      '/api/v1/ui/google/return',
      '/api/v1/ui/session',
      '/api/v1/ui/voice',
      '/health',
      '/meet-panel',
      '/ui',
      '/ui/',
      '/ui/*',
    ]);
    for (const route of open) expect(route.reason.length, route.url).toBeGreaterThan(20);

    const routes = operatorRoutes(server);
    expect(routes).toEqual([
      { method: 'GET', url: '/' },
      { method: 'GET', url: '/api/v1/door/hello' },
      { method: 'POST', url: '/api/v1/door/session' },
      { method: 'POST', url: '/api/v1/door/session/end' },
      { method: 'GET', url: '/api/v1/openapi.json' },
      ...operations.operations
        .filter((op) => op.surfaces.api)
        .map((op) => ({ method: 'POST', url: `/api/v1/operations/${op.name}` }))
        .sort((a, b) => a.url.localeCompare(b.url)),
      ...['ask', 'code', 'meeting', 'notes', 'pass', 'stop'].map((name) => ({
        method: 'POST',
        url: `/api/v1/panel/${name}`,
      })),
      { method: 'GET', url: '/api/v1/status' },
      { method: 'POST', url: '/api/v1/ui/approval' },
      { method: 'POST', url: '/api/v1/ui/booking' },
      { method: 'POST', url: '/api/v1/ui/device' },
      { method: 'GET', url: '/api/v1/ui/dictation' },
      { method: 'POST', url: '/api/v1/ui/flayr' },
      { method: 'POST', url: '/api/v1/ui/google' },
      { method: 'GET', url: '/api/v1/ui/google/return' },
      { method: 'POST', url: '/api/v1/ui/here' },
      { method: 'POST', url: '/api/v1/ui/installs' },
      { method: 'POST', url: '/api/v1/ui/joiner-sign-in' },
      { method: 'POST', url: '/api/v1/ui/key' },
      { method: 'POST', url: '/api/v1/ui/model' },
      { method: 'POST', url: '/api/v1/ui/operator-phone' },
      { method: 'POST', url: '/api/v1/ui/panel' },
      { method: 'POST', url: '/api/v1/ui/phone' },
      { method: 'POST', url: '/api/v1/ui/remove-setup-helper' },
      { method: 'POST', url: '/api/v1/ui/session' },
      { method: 'POST', url: '/api/v1/ui/setup-follow-up' },
      { method: 'GET', url: '/api/v1/ui/voice' },
      { method: 'GET', url: '/health' },
      { method: 'GET', url: '/meet-panel' },
      { method: 'GET', url: '/ui' },
      { method: 'GET', url: '/ui/' },
      { method: 'GET', url: '/ui/*' },
    ]);

    const operator = operatorTokenOf(home);
    const { token: ui } = await signIn(server, home);
    const closed = routes.filter((route) => !open.some((o) => o.url === route.url));
    expect(closed.length).toBeGreaterThan(0);
    for (const { method, url } of closed) {
      const path = pathOf(url);
      const json = method === 'POST' ? { payload: '{}', headers: { 'content-type': 'application/json' } } : {};
      const bare = await server.inject({ method: method as 'GET' | 'POST', url: path, ...json });
      expect(bare.statusCode, `${method} ${url}`).toBe(401);
      for (const token of [operator, ui]) {
        for (const name of ['token', 'access_token', 'bearer']) {
          const query = await server.inject({
            method: method as 'GET' | 'POST',
            url: `${path}?${name}=${token}`,
            ...json,
          });
          expect(query.statusCode, `${method} ${url} ?${name}=`).toBe(401);
        }
        const cookie = await server.inject({
          method: method as 'GET' | 'POST',
          url: path,
          ...json,
          headers: { ...(json.headers ?? {}), cookie: `token=${token}; authorization=Bearer ${token}` },
        });
        expect(cookie.statusCode, `${method} ${url} cookie`).toBe(401);
        const withHeader = await server.inject({
          method: method as 'GET' | 'POST',
          url: path,
          ...json,
          headers: { ...(json.headers ?? {}), authorization: `Bearer ${token}` },
        });
        expect(withHeader.statusCode, `${method} ${url} header`).not.toBe(401);
      }
    }

    // The open routes answer without a token.
    expect((await server.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    expect((await server.inject({ method: 'GET', url: '/ui/' })).statusCode).toBe(200);
    const exchange = await server.inject({
      method: 'POST',
      url: '/api/v1/ui/session',
      headers: SAME_ORIGIN,
      payload: '{"code":"ABCD-EFGH"}',
    });
    expect(exchange.statusCode).toBe(401);
    expect(exchange.headers['www-authenticate']).toBeUndefined();
  });
});
