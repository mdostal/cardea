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

function buildServer(env: Record<string, string | undefined> = {}, bindHost = '127.0.0.1') {
  const listReceptionists = async () => RECEPTIONISTS;
  const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
  const control = Object.assign(
    async (app: FastifyInstance) => {
      registerGuards(app, { bindHost, env });
      await app.register(createApiPlugin(operations, { home, services }));
    },
    { [Symbol.for('skip-override')]: true },
  );
  return track(
    createOperatorServer({
      version: 'test',
      host: bindHost,
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists },
      control,
    }),
  );
}

describe('R0.7 operator Host validation (B6b.4)', () => {
  it('unknown host header is refused', async () => {
    const app = buildServer();
    await app.ready();

    // Runs before route logic, including /health and unauthenticated API routes.
    const health = await app.inject({ method: 'GET', url: '/health', headers: { host: 'evil.example:8752' } });
    expect(health.statusCode).toBe(403);
    expect(health.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });

    const api = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/status.get',
      headers: { host: 'rebind.example', 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(api.statusCode).toBe(403);
    expect(api.json()).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });
  });

  it('configured host is accepted', async () => {
    const app = buildServer({ CARDEA_ALLOWED_HOSTS: 'ops.example.com, internal.example.net' });
    await app.ready();

    for (const host of [
      '127.0.0.1:8752',
      'localhost:8752',
      '[::1]:8752',
      'ops.example.com',
      'internal.example.net:443',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/status',
        headers: { ...bearer(TOKEN), host },
      });
      expect(res.statusCode, host).toBe(200);
    }
  });
});
