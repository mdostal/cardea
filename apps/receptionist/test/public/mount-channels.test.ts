// C4.20: a connected text channel's public routes are served by its own running instance, beside the
// phone channel's, with the raw body (channels plan 4.2). Once the channel is disconnected its route
// binding is stale: it names an adapter the lookup no longer returns, and the mount refuses it the way
// it refuses an unknown route. Hosts are loopback only; route ids are generated per test.
import { afterEach, describe, expect, it } from 'vitest';
import { channelAwareResolve } from '../../src/core/connected-side.js';
import { PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { newRouteId } from '../../src/public/route-id.js';
import { CHAT, channelsHome } from '../channels/harness.js';
import { CHANNEL, FAKE_ADAPTER, fakeInstance, mountedServer, send } from './support.js';

const CHAT_ROUTES = [{ kind: 'http', method: 'POST', pathSuffix: 'inbound', rawBody: true }] as const;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe('C4.20 public routes of connected channels', () => {
  it("a connected channel's route is served", async () => {
    const h = await channelsHome([{ id: CHAT, opts: { routes: CHAT_ROUTES, serveRoutes: true } }]);
    close = h.close;
    expect((await h.run(['channels', 'connect', 'studio', CHAT], h.person)).code).toBe(0);
    await h.connected.sync();
    const probe = h.probes.get(CHAT);

    // The phone channel as the resolver answers it, and one route bound to each adapter.
    const phone = fakeInstance('phone');
    const phoneRoute = newRouteId();
    const chatRoute = newRouteId();
    const bindings: Record<string, { scopeId: string; adapterId: string }> = {
      [phoneRoute]: { scopeId: 'studio', adapterId: FAKE_ADAPTER.adapterId },
      [chatRoute]: { scopeId: 'studio', adapterId: CHAT },
    };
    const server = await mountedServer({
      adapters: [FAKE_ADAPTER, { adapterId: CHAT, capability: CHANNEL, routes: CHAT_ROUTES }],
      resolveBinding: async (routeId) => bindings[routeId],
      resolve: channelAwareResolve(
        async (scopeId) =>
          scopeId === 'studio'
            ? { ok: true, adapterId: FAKE_ADAPTER.adapterId, instance: phone }
            : { ok: false, reason: 'not configured' },
        (scopeId) => (scopeId === 'studio' ? h.connected : undefined),
      ),
    });

    const phoneBody = Buffer.from('CallSid=CA-example-0001&From=%2B13125550100\n', 'utf8');
    const toPhone = await send(`${server.url}/hooks/${phoneRoute}/voice`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(phoneBody.length) },
      body: phoneBody,
    });
    expect(toPhone.status).toBe(200);
    expect(toPhone.body).toBe('handled by phone');
    expect(phone.requests.at(-1)?.rawBody?.equals(phoneBody)).toBe(true);

    const chatBody = '{"text":  "héllo from a placeholder chat",\n "user": "U-example" }';
    const toChat = await send(`${server.url}/hooks/${chatRoute}/inbound`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(chatBody)) },
      body: chatBody,
    });
    expect(toChat.status).toBe(200);
    expect(toChat.body).toBe(`handled by ${CHAT}`);
    expect(probe?.requests).toEqual([{ route: 'inbound', rawBody: chatBody }]);
    // Each route reached its own adapter only.
    expect(phone.requests).toHaveLength(1);

    // Disconnected: the binding is left behind on purpose and is refused; the phone still answers.
    expect((await h.run(['channels', 'disconnect', 'studio', CHAT, '--yes'])).code).toBe(0);
    const stale = await send(`${server.url}/hooks/${chatRoute}/inbound`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(chatBody)) },
      body: chatBody,
    });
    expect(stale.status).toBe(404);
    expect(stale.body).toBe(PUBLIC_NOT_FOUND_BODY);
    expect(probe?.requests).toHaveLength(1);
    expect(phone.requests).toHaveLength(1);
    expect((await send(`${server.url}/hooks/${phoneRoute}/voice`, { method: 'POST' })).status).toBe(200);
  });
});
