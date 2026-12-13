import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerGuards } from '../../src/control/guards.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer, openOperatorRoutes, operatorRoutes } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';

const home = 'fixture' as HomePath;

function buildServer() {
  const { log, lines } = captureLogger();
  const listReceptionists = async () => RECEPTIONISTS;
  const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
  const control = Object.assign(
    async (app: FastifyInstance) => {
      registerGuards(app, { bindHost: '127.0.0.1', env: {}, failedAuthLimit: 1000 });
      await app.register(createApiPlugin(operations, { home, services }));
      app.post('/mcp', async () => ({ ok: true }));
    },
    { [Symbol.for('skip-override')]: true },
  );
  const app = track(
    createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: log,
      api: { readToken: async () => TOKEN, listReceptionists },
      control,
    }),
  );
  return { app, lines };
}

describe('R0.7 operator API bearer auth (B6b.3)', () => {
  it('every api and mcp route returns 401 without a bearer', async () => {
    const { app, lines } = buildServer();
    await app.ready();

    const open = new Set(openOperatorRoutes(app).map((r) => r.url));
    const routes = operatorRoutes(app).filter((r) => !open.has(r.url));
    expect(routes.length).toBeGreaterThan(2);
    expect(routes.some((r) => r.url === '/mcp')).toBe(true);
    expect(routes.some((r) => r.url === '/api/v1/openapi.json')).toBe(true);

    let failures = 0;
    for (const route of routes) {
      const res = await app.inject({
        method: route.method as 'GET' | 'POST',
        url: route.url,
        headers: route.method === 'POST' ? { 'content-type': 'application/json' } : {},
        ...(route.method === 'POST' ? { payload: '{}' } : {}),
      });
      if (res.statusCode !== 401) failures += 1;
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(401);
    }
    expect(failures).toBe(0);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('token in query or cookie is rejected', async () => {
    const { app, lines } = buildServer();
    await app.ready();

    const attempts = [
      { url: `/api/v1/openapi.json?token=${TOKEN}`, headers: {} },
      { url: '/api/v1/openapi.json', headers: { cookie: `token=${TOKEN}` } },
      { url: '/api/v1/openapi.json', headers: { authorization: `Basic ${TOKEN}` } },
      { url: '/api/v1/openapi.json', headers: { authorization: TOKEN } },
      { url: '/api/v1/openapi.json', headers: { authorization: 'Bearer wrong-token-value' } },
    ];

    for (const attempt of attempts) {
      const res = await app.inject({ method: 'GET', url: attempt.url, headers: attempt.headers });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: { code: 'unauthorized', message: 'unauthorized' } });
    }

    const dumped = lines.join('\n');
    expect(dumped).not.toContain(TOKEN);
    expect(dumped).not.toContain('wrong-token-value');
  });
});
