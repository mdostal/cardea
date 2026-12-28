import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerGuards } from '../../src/control/guards.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';

const home = 'fixture' as HomePath;

function buildServer(env: Record<string, string | undefined> = {}) {
  const listReceptionists = async () => RECEPTIONISTS;
  const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
  const control = Object.assign(
    async (app: FastifyInstance) => {
      registerGuards(app, { bindHost: '127.0.0.1', env });
      await app.register(createApiPlugin(operations, { home, services }));
    },
    { [Symbol.for('skip-override')]: true },
  );
  return track(
    createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists },
      control,
    }),
  );
}

describe('R0.7 operator HTTP hardening (B6b.24)', () => {
  it('form post and text/plain post are refused', async () => {
    const app = buildServer();
    await app.ready();

    const form = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(TOKEN), 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'a=1',
    });
    expect(form.statusCode).toBe(415);
    expect(form.json()).toEqual({ error: { code: 'invalid_input', message: 'invalid input' } });

    const text = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { ...bearer(TOKEN), 'content-type': 'text/plain' },
      payload: '{}',
    });
    expect(text.statusCode).toBe(415);
    expect(text.json()).toEqual({ error: { code: 'invalid_input', message: 'invalid input' } });
  });

  it('no cors headers', async () => {
    const app = buildServer({ CARDEA_ALLOWED_ORIGINS: 'https://trusted.example' });
    await app.ready();

    const responses = [
      await app.inject({ method: 'GET', url: '/health' }),
      await app.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) }),
      await app.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: { ...bearer(TOKEN), origin: 'https://trusted.example' },
      }),
      await app.inject({ method: 'GET', url: '/api/v1/status', headers: { origin: 'https://evil.example' } }),
    ];

    for (const res of responses) {
      for (const header of Object.keys(res.headers)) {
        expect(header.toLowerCase()).not.toMatch(/^access-control-/);
      }
    }
  });

  it('foreign origin and cross-site are refused', async () => {
    const app = buildServer();
    await app.ready();

    const foreign = await app.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { ...bearer(TOKEN), origin: 'https://evil.example' },
    });
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });

    const crossSite = await app.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { ...bearer(TOKEN), 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.statusCode).toBe(403);
    expect(crossSite.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });

    const allowedApp = buildServer({ CARDEA_ALLOWED_ORIGINS: 'https://trusted.example' });
    await allowedApp.ready();
    const allowed = await allowedApp.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { ...bearer(TOKEN), origin: 'https://trusted.example' },
    });
    expect(allowed.statusCode).toBe(200);
  });
});
