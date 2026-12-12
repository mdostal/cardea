import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createOperatorServer, operatorRoutes } from '../../src/http/operator.js';
import type { StatusEntry } from '../../src/http/routes/status.js';
import { bearer, captureLogger, operatorServer, RECEPTIONISTS, TOKEN, track } from './support.js';

const snapshot = JSON.parse(readFileSync(new URL('./operator-routes.snapshot.json', import.meta.url), 'utf8'));

describe('R0.7 listeners and trust boundary', () => {
  it('operator route inventory matches the snapshot', async () => {
    const server = operatorServer();
    await server.ready();
    expect(operatorRoutes(server)).toEqual(snapshot);
    expect(snapshot).toEqual([
      { method: 'GET', url: '/api/v1/status' },
      { method: 'GET', url: '/health' },
    ]);

    // GET only: no other method reaches either route, with or without the token.
    for (const { url } of operatorRoutes(server)) {
      for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
        const response = await server.inject({ method, url, headers: bearer(TOKEN) });
        expect(response.statusCode, `${method} ${url}`).toBe(404);
      }
    }
  });

  it('without the token-protected routes the operator listener serves /health only', async () => {
    const server = track(
      createOperatorServer({ version: '9.9.9-test', host: '127.0.0.1', port: 0, logger: captureLogger().log }),
    );
    await server.ready();
    expect(operatorRoutes(server)).toEqual([{ method: 'GET', url: '/health' }]);
    expect((await server.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) })).statusCode).toBe(
      404,
    );
  });

  it('status lists each receptionist with slug, brand, state and reason only', async () => {
    const withExtras = [
      { ...RECEPTIONISTS[0], id: 'internal-id', blurb: 'internal blurb', lastError: null },
      { ...RECEPTIONISTS[1], createdAt: '2026-01-01T00:00:00.000Z' },
    ] as unknown as StatusEntry[];
    const server = operatorServer({ listReceptionists: async () => withExtras });

    const response = await server.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      receptionists: [
        { slug: 'studio', brand: 'Example Studio', state: 'ready' },
        { slug: 'annex', brand: 'Example Annex', state: 'blocked', reason: 'migration failed' },
      ],
    });
    expect(response.body).not.toMatch(/internal|createdAt/);
  });

  it('status reads the receptionists on every request and lists none for an empty install', async () => {
    let current: StatusEntry[] = [];
    const server = operatorServer({ listReceptionists: async () => current });
    const get = async () =>
      (await server.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) })).json();
    expect(await get()).toEqual({ receptionists: [] });
    current = RECEPTIONISTS;
    expect(await get()).toEqual({ receptionists: RECEPTIONISTS });
  });

  it('a failure behind the status route is a 500 that says nothing about the cause', async () => {
    const { log, text } = captureLogger();
    const server = operatorServer({
      log,
      listReceptionists: async () => {
        throw new Error('registry unavailable: detail-for-the-log-only');
      },
    });
    const response = await server.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal_error' });
    expect(text()).toContain('detail-for-the-log-only');
    expect(text()).not.toContain(TOKEN);
  });
});
