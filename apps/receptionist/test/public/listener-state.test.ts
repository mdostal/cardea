import { describe, expect, it } from 'vitest';
import { type AdapterMechanism, createAdapterMechanism, routedAdapters, startService } from '../../src/core/main.js';
import type { StartHook, StartHookContext } from '../../src/core/start-hooks.js';
import { createPublicServer, PUBLIC_LIMITS, PUBLIC_NOT_FOUND_BODY, PUBLIC_PING_BODY } from '../../src/http/public.js';
import { publicRoutePath } from '../../src/public/route-grammar.js';
import { newRouteId } from '../../src/public/route-id.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { captureLogger } from '../http/support.js';
import { onCleanup } from '../store/fixtures.js';
import { homeWith } from '../support/adapter-home.js';
import {
  CHANNEL,
  type FakeInstance,
  fakeInstance,
  handshake,
  LOOPBACK,
  memoryBindings,
  mountedServer,
  NO_ROUTES,
  routedDescriptor,
  send,
} from './support.js';

const BOTH = { operator: { host: LOOPBACK, port: 0 }, public: { host: LOOPBACK, port: 0 } };

/** A mechanism whose one channel adapter declares routes (or none), chosen for every receptionist. */
function mechanismWith(routes: unknown): { mechanism: AdapterMechanism; created: Map<string, FakeInstance> } {
  const created = new Map<string, FakeInstance>();
  const adapter = routedDescriptor(
    'channel.fake',
    (scopeId) => {
      const instance = fakeInstance(scopeId);
      created.set(scopeId, instance);
      return instance;
    },
    routes,
  );
  const mechanism = createAdapterMechanism({
    env: {},
    capabilities: [CHANNEL],
    adapters: [adapter],
    choose: (_scopeId, capability) =>
      capability === CHANNEL ? { adapterId: adapter.id, settings: {}, revision: 1 } : null,
  });
  return { mechanism, created };
}

describe('S1.76 the public listener and its limits', () => {
  it('public listener only when routes exist', async () => {
    const home = await homeWith('studio', 'annex');

    // No adapter declares routes: the public listener stays off even though a port is configured.
    for (const routes of [NO_ROUTES, []]) {
      const { mechanism } = mechanismWith(routes);
      expect(routedAdapters(mechanism.registry)).toEqual([]);
      const { log, text } = captureLogger();
      const off = await startService({ home, logger: log, config: BOTH, mechanism });
      onCleanup(() => off.close());
      expect(off.publicUrl).toBeUndefined();
      expect(off.listeners.public).toBeUndefined();
      expect(text()).toContain('public listener not started: no adapter declares routes');
      expect(text()).not.toContain('public listener enabled');
      await off.close();
    }
    // Of the adapters of this build, the phone channels, the hosted meeting bot, Slack, the agent channel and the Retell and Plivo phone agents declare routes.
    expect(routedAdapters(createAdapterMechanism({ env: {} }).registry).map((adapter) => adapter.adapterId)).toEqual([
      'channel.phone-signalwire',
      'channel.phone-telnyx',
      'channel.phone-bandwidth',
      'channel.phone-plivo',
      'channel.phone-sinch',
      'channel.phone-twilio',
      'channel.meet-hosted',
      'channel.slack',
      'channel.a2a',
      'phone_agent.retell',
      'phone_agent.plivo',
    ]);

    // One adapter declares routes: the listener starts, and a bound id reaches its receptionist.
    const { mechanism, created } = mechanismWith([
      { kind: 'http', method: 'POST', pathSuffix: 'voice', rawBody: true },
      { kind: 'ws', method: 'GET', pathSuffix: 'relay' },
    ]);
    expect(routedAdapters(mechanism.registry).map((adapter) => adapter.adapterId)).toEqual(['channel.fake']);
    let ctx: StartHookContext | undefined;
    const capture: StartHook = {
      name: 'capture',
      start: async (given) => {
        ctx = given;
      },
      stop: async () => {},
    };
    const { log, text } = captureLogger();
    const on = await startService({ home, logger: log, config: BOTH, mechanism, hooks: [capture] });
    onCleanup(() => on.close());
    expect(on.publicUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(text()).toContain('public listener enabled');
    expect(ctx?.publicUrl).toBe(on.publicUrl);
    expect(ctx?.operatorUrl).toBe(on.operatorUrl);

    const bindings = ctx?.bindings;
    if (bindings === undefined) throw new Error('the hooks got no bindings');
    const row = async (slug: string) => {
      const system = await openSystemStore(home);
      try {
        return (await system.listReceptionists()).find((entry) => entry.slug === slug);
      } finally {
        await system.close();
      }
    };
    const studioRow = await row('studio');
    const annexRow = await row('annex');
    if (studioRow === undefined || annexRow === undefined) throw new Error('the receptionists are not registered');
    const forStudio = await bindings.bindRoute({ receptionistId: studioRow.id }, 'channel.fake');
    const forAnnex = await bindings.bindRoute({ receptionistId: annexRow.id }, 'channel.fake');

    const answer = await send(`${on.publicUrl}${publicRoutePath('http', forStudio.routeId, 'voice')}`, {
      method: 'POST',
      body: 'a=1\n',
    });
    expect(answer).toMatchObject({ status: 200, body: 'handled by studio' });
    expect(created.get('studio')?.requests[0]?.rawBody?.toString('utf8')).toBe('a=1\n');
    expect(created.has('annex')).toBe(false);
    expect(await handshake(`${on.publicUrl}${publicRoutePath('ws', forAnnex.routeId, 'relay')}`)).toMatchObject({
      upgraded: true,
    });
    expect(created.get('annex')?.sockets).toHaveLength(1);
    expect(created.get('studio')?.sockets).toHaveLength(0);

    // The operator API is still not on the public listener, and the mount is not on the operator listener.
    for (const path of ['/health', '/api/v1/status', `/hooks/${newRouteId()}/voice`]) {
      const refused = await send(`${on.publicUrl}${path}`);
      expect(refused.status, path).toBe(404);
      expect(refused.body, path).toBe(PUBLIC_NOT_FOUND_BODY);
    }
    for (const path of ['/_cardea/ping', publicRoutePath('http', forStudio.routeId, 'voice')]) {
      expect((await send(`${on.operatorUrl}${path}`, { method: path.includes('ping') ? 'GET' : 'POST' })).status).toBe(
        404,
      );
    }

    await on.close();
    await expect(send(`${on.publicUrl}/_cardea/ping`)).rejects.toThrow();
  });

  it('ping is fixed', async () => {
    const id = newRouteId();
    const instance = fakeInstance('studio');
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));

    const first = await send(`${server.url}/_cardea/ping`);
    expect(first.status).toBe(200);
    expect(first.body).toBe(PUBLIC_PING_BODY);
    expect(PUBLIC_PING_BODY).toBe('{"ok":true}');
    expect(first.headers).toEqual({
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(PUBLIC_PING_BODY.length),
      connection: 'close',
    });
    // The same answer whatever is sent with it: it names no receptionist, version or product.
    for (const suffix of ['', '?receptionist=studio', `?id=${id}`]) {
      const again = await send(`${server.url}/_cardea/ping${suffix}`, {
        headers: { authorization: 'Bearer fixture-token' },
      });
      expect(again).toEqual(first);
    }
    expect(JSON.stringify(first)).not.toMatch(/studio|fastify|cardea|node|version/i);
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
      expect((await send(`${server.url}/_cardea/ping`, { method })).status, method).toBe(404);
    }
    expect(instance.requests).toHaveLength(0);

    // Without a mount the public server has no ping either.
    const bare = createPublicServer();
    onCleanup(() => bare.close());
    expect((await bare.inject({ method: 'GET', url: '/_cardea/ping' })).statusCode).toBe(404);
  });

  it('each bound route has a request rate limit, and the upgrade request counts too', async () => {
    const id = newRouteId();
    const otherId = newRouteId();
    const instance = fakeInstance('studio');
    const other = fakeInstance('annex');
    let now = 1_000_000;
    const server = await mountedServer({
      ...memoryBindings({ [id]: { scopeId: 'studio', instance }, [otherId]: { scopeId: 'annex', instance: other } }),
      requestsPerMinute: 3,
      now: () => now,
    });
    const post = (routeId: string) => send(`${server.url}/hooks/${routeId}/voice`, { method: 'POST', body: 'a=1' });

    for (let n = 0; n < 3; n += 1) expect((await post(id)).status).toBe(200);
    const limited = await post(id);
    expect(limited.status).toBe(429);
    expect(limited.body).toBe('{"error":"rate_limited"}');
    expect(instance.requests).toHaveLength(3);

    // Another route of the same id, and another receptionist's id, have their own count.
    expect((await send(`${server.url}/hooks/${id}/status`)).status).toBe(200);
    expect((await post(otherId)).status).toBe(200);
    // Unknown ids are refused as unknown however many arrive: they are never counted.
    for (let n = 0; n < 10; n += 1) expect((await post(newRouteId())).status).toBe(404);

    for (let n = 0; n < 3; n += 1) {
      expect(await handshake(`${server.url}/ws/${id}/relay`)).toMatchObject({ upgraded: true });
    }
    expect(await handshake(`${server.url}/ws/${id}/relay`)).toMatchObject({ upgraded: false, status: 429 });
    expect(instance.sockets).toHaveLength(3);

    // The next minute starts a new count.
    now += 60_000;
    expect((await post(id)).status).toBe(200);
  });

  it('the listener carries the body, header, request and idle limits', async () => {
    expect(PUBLIC_LIMITS).toEqual({
      bodyBytes: 65_536,
      headersTimeoutMs: 10_000,
      requestTimeoutMs: 15_000,
      connectionTimeoutMs: 60_000,
      keepAliveTimeoutMs: 5_000,
    });
    const server = await mountedServer(memoryBindings({}));
    const node = server.app.server;
    expect(node.headersTimeout).toBe(PUBLIC_LIMITS.headersTimeoutMs);
    expect(node.requestTimeout).toBe(PUBLIC_LIMITS.requestTimeoutMs);
    expect(node.timeout).toBe(PUBLIC_LIMITS.connectionTimeoutMs);
    expect(node.keepAliveTimeout).toBe(PUBLIC_LIMITS.keepAliveTimeoutMs);
    expect(server.app.initialConfig.bodyLimit).toBe(PUBLIC_LIMITS.bodyBytes);
  });
});
