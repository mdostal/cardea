import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createPublicServer, PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { bearer, TOKEN, track } from './support.js';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
const PATHS = ['/', '/health', '/api/v1/status', '/public/intake', '/webhooks/carrier', '/a/b/c?x=1', '/%'];

describe('R0.7 listeners and trust boundary', () => {
  it('public instance has zero routes and a fixed 404', async () => {
    const open = track(createPublicServer());
    await open.ready();
    expect(open.printRoutes()).toBe('(empty tree)');
    expect(PUBLIC_NOT_FOUND_BODY).toBe('{"error":"not_found"}');

    for (const method of METHODS) {
      for (const url of PATHS) {
        const response = await open.inject({ method, url, headers: bearer(TOKEN) });
        expect(response.statusCode, `${method} ${url}`).toBe(404);
        expect(response.body, `${method} ${url}`).toBe(method === 'HEAD' ? '' : PUBLIC_NOT_FOUND_BODY);
        expect(response.headers.server).toBeUndefined();
        expect(response.headers['x-powered-by']).toBeUndefined();
        expect(Object.keys(response.headers).filter((name) => /version|server|powered/i.test(name))).toEqual([]);
        expect(JSON.stringify(response.headers)).not.toMatch(/fastify|cardea|node/i);
      }
    }

    // Requests Fastify would answer itself (a body it cannot parse, a type it does not know, one too large).
    for (const [type, payload] of [
      ['application/json', '{not json'],
      ['application/json', ''],
      ['text/unknown-type', 'x'],
      ['application/json', JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024) })],
    ] as const) {
      const response = await open.inject({
        method: 'POST',
        url: '/public/intake',
        headers: { 'content-type': type },
        payload,
      });
      expect(response.statusCode, type).toBe(404);
      expect(response.body).toBe(PUBLIC_NOT_FOUND_BODY);
    }
  });

  it('public instance answers the same over a real socket', async () => {
    const open = track(createPublicServer());
    await open.listen({ host: '127.0.0.1', port: 0 });
    const { port } = open.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/status`, { headers: bearer(TOKEN) });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(PUBLIC_NOT_FOUND_BODY);
    expect(response.headers.get('server')).toBeNull();
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  it('the mount hook is the only way a route gets onto the public instance', async () => {
    const open = track(
      createPublicServer({
        mount: (app) => {
          app.get('/public/ping', async () => ({ ok: true }));
        },
      }),
    );
    expect((await open.inject({ method: 'GET', url: '/public/ping' })).statusCode).toBe(200);
    expect((await open.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) })).statusCode).toBe(404);
  });
});
