import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { BROWSER_RATE_FACTOR, registerGuards } from '../../src/control/guards.js';
import type { HomePath } from '../../src/home/resolve.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';

const home = 'fixture' as HomePath;

function buildServer(env: Record<string, string | undefined>, failedAuthLimit = 3) {
  const { log, lines } = captureLogger();
  const listReceptionists = async () => RECEPTIONISTS;
  const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
  const control = Object.assign(
    async (app: FastifyInstance) => {
      registerGuards(app, { bindHost: '127.0.0.1', env, failedAuthLimit, now: () => 1_700_000_000_000 });
      await app.register(createApiPlugin(operations, { home, services }));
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

describe('R0.7 operator API rate limiter (B6b.12)', () => {
  it('api requests over the limit get 429', async () => {
    const { app, lines } = buildServer({ CARDEA_API_RATE_LIMIT: '3' });
    await app.ready();

    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) });
      expect(res.statusCode).toBe(200);
    }

    const limited = await app.inject({ method: 'GET', url: '/api/v1/status', headers: bearer(TOKEN) });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: { code: 'rate_limited', message: 'rate limited' } });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('a signed-in browser gets a larger allowance than a token', async () => {
    const app = track(Fastify());
    const ui = { id: 'ui_1', scopes: ['read'], receptionists: 'all' } as const;
    registerBearerAuth(app, {
      open: [],
      readToken: async () => TOKEN,
      resolveUiToken: async (presented) => (presented === 'browser' ? (ui as never) : undefined),
    });
    registerGuards(app, { bindHost: '127.0.0.1', env: {}, rateLimit: 2, now: () => 1_700_000_000_000 });
    app.get('/x', async () => 'ok');
    await app.ready();
    const ask = async (token: string) =>
      (await app.inject({ method: 'GET', url: '/x', headers: bearer(token) })).statusCode;
    for (let i = 0; i < 2 * BROWSER_RATE_FACTOR; i += 1) expect(await ask('browser')).toBe(200);
    expect(await ask('browser')).toBe(429);
    expect(await ask(TOKEN)).toBe(200);
    expect(await ask(TOKEN)).toBe(200);
    expect(await ask(TOKEN)).toBe(429);
  });

  it('failed auth is limited', async () => {
    const { app, lines } = buildServer({}, 2);
    await app.ready();

    const badToken = 'secret-wrong-token-never-log';
    for (let i = 0; i < 2; i += 1) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/openapi.json',
        headers: { authorization: `Bearer ${badToken}` },
      });
      expect(res.statusCode).toBe(401);
    }

    const limited = await app.inject({
      method: 'GET',
      url: '/api/v1/openapi.json',
      headers: { authorization: `Bearer ${badToken}` },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: { code: 'rate_limited', message: 'rate limited' } });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(lines.join('\n')).not.toContain(badToken);
  });
});
