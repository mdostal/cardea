import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { allowedHostsFrom, registerGuards } from '../../src/control/guards.js';
import { createMcpHttpPlugin } from '../../src/control/mcp/http.js';
import { instanceServices, type StartedService, startService } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorToken, OPERATOR_TOKEN_KEY, secretsPath } from '../../src/home/token.js';
import { characterModelMount } from '../../src/http/character-model.js';
import { startListeners } from '../../src/http/listeners.js';
import { liveMediaMount } from '../../src/http/live-media.js';
import { createOperatorServer, operatorRoutes } from '../../src/http/operator.js';
import { createPublicServer, PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { recordingPlaybackMount } from '../../src/http/recording-playback.js';
import type { StatusEntry } from '../../src/http/routes/status.js';
import { operations } from '../../src/operations/index.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, receptionistDbPath } from '../store/fixtures.js';
import { bearer, captureLogger, eventStreams, operatorServer, RECEPTIONISTS, TOKEN, track } from './support.js';

const snapshot = JSON.parse(readFileSync(new URL('./operator-routes.snapshot.json', import.meta.url), 'utf8'));

describe('R0.7 listeners and trust boundary', () => {
  it('operator route inventory matches the F6b snapshot', async () => {
    const home = makeHome();
    const services = instanceServices({});
    const buildOperator = (mcpHttp: boolean) => {
      const env: Record<string, string | undefined> = mcpHttp ? { CARDEA_MCP_HTTP: '1' } : {};
      const streams = eventStreams();
      const control = Object.assign(
        async (app: FastifyInstance) => {
          registerGuards(app, { bindHost: '127.0.0.1', env });
          await app.register(createApiPlugin(operations, { home, services }));
          if (env.CARDEA_MCP_HTTP === '1') {
            await app.register(
              createMcpHttpPlugin(
                operations,
                { home, services },
                { policy: { bindHost: '127.0.0.1', allowedHosts: allowedHostsFrom(env) } },
              ),
            );
          }
        },
        { [Symbol.for('skip-override')]: true },
      );
      const server = createOperatorServer({
        version: '9.9.9-test',
        host: '127.0.0.1',
        port: 0,
        logger: captureLogger().log,
        api: {
          readToken: async () => TOKEN,
          listReceptionists: async () => RECEPTIONISTS,
        },
        control,
        events: { streams },
        recordings: recordingPlaybackMount({ home, play: async () => ({ kind: 'no_call' }) }),
        characterModels: characterModelMount({ home, answering: async () => undefined }),
        liveMedia: liveMediaMount({
          media: { camera: () => undefined, room: () => undefined, voice: () => undefined },
        }),
      });
      server.addHook('onClose', async () => streams.close());
      return track(server);
    };

    const withoutMcp = buildOperator(false);
    await withoutMcp.ready();
    const routesWithoutMcp = operatorRoutes(withoutMcp);
    expect(routesWithoutMcp).toEqual(snapshot);
    expect(routesWithoutMcp.some((r) => r.url === '/mcp')).toBe(false);

    const withMcp = buildOperator(true);
    await withMcp.ready();
    const routesWithMcp = operatorRoutes(withMcp);
    const mcpRoutes = routesWithMcp.filter((r) => r.url === '/mcp');
    expect(mcpRoutes.length).toBeGreaterThan(0);
    expect(routesWithMcp.filter((r) => r.url !== '/mcp')).toEqual(snapshot);

    // Public Fastify instance still has zero routes.
    const publicServer = track(createPublicServer());
    await publicServer.ready();
    expect(publicServer.printRoutes()).toBe('(empty tree)');
  });

  it('the try-it operations are served on the operator listener only, never on the public one (PANT-3007)', async () => {
    const home = makeHome();
    const services = instanceServices({});
    const listeners = await startListeners({
      config: { operator: { host: '127.0.0.1', port: 0 }, public: { host: '127.0.0.1', port: 0 } },
      readToken: async () => TOKEN,
      listReceptionists: async () => RECEPTIONISTS,
      audit: async () => {},
      log: captureLogger().log,
      control: Object.assign(
        async (app: FastifyInstance) => {
          registerGuards(app, { bindHost: '127.0.0.1', env: {} });
          await app.register(createApiPlugin(operations, { home, services }));
        },
        { [Symbol.for('skip-override')]: true },
      ),
    });
    track(listeners.operator);
    track(listeners.public);
    const open = listeners.public;
    if (open === undefined) throw new Error('the public listener did not start');
    const urlOf = (server: FastifyInstance) => {
      const address = server.server.address();
      if (address === null || typeof address === 'string') throw new Error('not listening on a port');
      return `http://127.0.0.1:${address.port}`;
    };
    const inputs: Record<string, unknown> = {
      'try.start': { slug: 'studio' },
      'try.say': { session_id: 'try-0001', text: 'what can you do?' },
      'try.end': { session_id: 'try-0001' },
    };
    const post = (base: string, name: string, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/v1/operations/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(inputs[name]),
      });

    for (const name of Object.keys(inputs)) {
      expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
      // The public listener has no such route, token or no token.
      for (const headers of [{}, bearer(TOKEN)]) {
        const response = await post(urlOf(open), name, headers);
        expect([name, response.status, await response.text()]).toEqual([name, 404, PUBLIC_NOT_FOUND_BODY]);
      }
      // The operator listener has it: no token is refused, and with the token the operation itself answers.
      // No operator service runs here, so it is refused with the command that starts one, never a 404.
      expect((await post(urlOf(listeners.operator), name)).status, name).toBe(401);
      const served = await post(urlOf(listeners.operator), name, bearer(TOKEN));
      expect(served.status, name).not.toBe(404);
      expect(await served.text(), name).toMatch(/cardea start/);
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

describe('R0.5 start and status on a real home', () => {
  /** An initialised home (registry and operator token) with the named receptionists. */
  async function homeWith(...names: string[]): Promise<HomePath> {
    const home = makeHome();
    const registry = await openSystemStore(home);
    try {
      for (const name of names) await addReceptionist(home, registry, name, { brand: `Example ${name}` });
    } finally {
      await registry.close();
    }
    createOperatorToken(home);
    return home;
  }

  /** The real composition root on loopback and an ephemeral port, with no environment at all. */
  async function start(home: HomePath, log = captureLogger().log): Promise<StartedService> {
    const service = await startService({
      home,
      env: {},
      logger: log,
      config: { operator: { host: '127.0.0.1', port: 0 } },
    });
    track(service.listeners.operator);
    return service;
  }

  /** The token as an operator would copy it from the home; the service never hands it out. */
  const tokenOf = (home: HomePath) =>
    readFileSync(secretsPath(home), 'utf8').match(new RegExp(`^${OPERATOR_TOKEN_KEY}=(.+)$`, 'm'))?.[1] ?? '';

  async function status(service: StartedService, token?: string) {
    const response = await fetch(`${service.operatorUrl}/api/v1/status`, {
      headers: token === undefined ? {} : bearer(token),
    });
    const body = (await response.json()) as { error?: string; receptionists?: { reason?: string }[] };
    return { status: response.status, body };
  }

  it('starts healthy with nothing configured', async () => {
    // No receptionist, no adapter, no provider key, no environment: nothing here can use a network.
    const home = await homeWith();
    const service = await start(home);

    expect(service.receptionists).toEqual([]);
    expect(service.publicUrl).toBeUndefined();
    expect(service.listeners.public).toBeUndefined();
    const health = await fetch(`${service.operatorUrl}/health`);
    expect(health.status).toBe(200);
    const url = `${service.operatorUrl}/.well-known/pantheon-update`;
    expect((await fetch(url)).status).toBe(401);
    const updates = await fetch(url, { headers: { authorization: `Bearer ${tokenOf(home)}` } });
    expect(await updates.json()).toMatchObject({
      schema: 'pantheon.update-status/v1',
      updates: 'off',
      latest: null,
      last_result: null,
    });
    expect(await health.json()).toMatchObject({ status: 'ok', service: 'cardea' });
    expect(await status(service, tokenOf(home))).toEqual({ status: 200, body: { receptionists: [] } });
    expect((await status(service)).status).toBe(401);
  });

  it('lists every healthy receptionist', async () => {
    const home = await homeWith('studio', 'personal');
    const service = await start(home);
    const both = [
      { slug: 'studio', brand: 'Example studio', state: 'ready' },
      { slug: 'personal', brand: 'Example personal', state: 'ready' },
    ];
    expect(service.receptionists).toEqual(both);
    expect(service.operatorUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await status(service, tokenOf(home))).toEqual({ status: 200, body: { receptionists: both } });
    expect(await status(service)).toEqual({ status: 401, body: { error: 'unauthorized' } });
    expect((await status(service, TOKEN)).status).toBe(401);
  });

  it('reads the registry on every request', async () => {
    const home = await homeWith('studio');
    const service = await start(home);
    const registry = await openSystemStore(home);
    try {
      await addReceptionist(home, registry, 'annex', { brand: 'Example Annex' });
    } finally {
      await registry.close();
    }
    expect((await status(service, tokenOf(home))).body).toEqual({
      receptionists: [
        { slug: 'studio', brand: 'Example studio', state: 'ready' },
        { slug: 'annex', brand: 'Example Annex', state: 'ready' },
      ],
    });
  });

  it('a receptionist whose store is blocked is reported and the others stay ready', async () => {
    const home = await homeWith('studio', 'annex', 'personal');
    // Not a database any more: this receptionist cannot open.
    writeFileSync(receptionistDbPath(home, 'annex'), 'not a database');

    const { log, text } = captureLogger();
    const service = await start(home, log);
    const expected = [
      { slug: 'studio', brand: 'Example studio', state: 'ready' },
      { slug: 'annex', brand: 'Example annex', state: 'blocked', reason: 'open_failed' },
      { slug: 'personal', brand: 'Example personal', state: 'ready' },
    ];
    expect(service.receptionists).toEqual(expected);
    const answer = await status(service, tokenOf(home));
    expect(answer).toEqual({ status: 200, body: { receptionists: expected } });

    // The reason is a short code: it holds no path, and neither it nor the log holds the token.
    const reason = answer.body.receptionists?.[1]?.reason ?? '';
    expect(reason).toBe('open_failed');
    expect(reason).not.toContain(home);
    expect(reason).not.toContain(join('receptionists', 'annex'));
    expect(JSON.stringify(answer.body) + text()).not.toContain(tokenOf(home));
    expect((await fetch(`${service.operatorUrl}/health`)).status).toBe(200);
  });

  it('refuses a home that holds no instance, before anything listens', async () => {
    const home = makeHome();
    await expect(
      startService({
        home,
        env: {},
        logger: captureLogger().log,
        config: { operator: { host: '127.0.0.1', port: 0 } },
      }),
    ).rejects.toThrow(/is not a Cardea instance home yet\. Run `cardea init`/);
  });
});
