// J3.102: a joiner that declares routes is reached on the public listener through the receptionist that
// lists it and is in a meeting with it, through no other, and beside every route there was before.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEET_HOSTED_ID } from '../../src/adapters/channel/meet-hosted/settings.js';
import { channelAwareResolve } from '../../src/core/connected-side.js';
import { routedAdapters } from '../../src/core/main.js';
import { PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { newRouteId } from '../../src/public/route-id.js';
import { hostedRig } from '../adapters/meet-hosted/rig.js';
import { type HostedHome, hostedHome } from '../meetings/hosted-rig.js';
import { LINK } from '../operations/meetings-home.js';
import { HOSTED_KEY, PUBLIC_URL, said, signed } from '../support/fake-hosted-bot.js';
import { SLUG } from '../support/fake-providers.js';
import { CHANNEL, FAKE_ADAPTER, fakeInstance, mountedServer, send } from './support.js';

let h: HostedHome | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const ROUTES = [{ kind: 'http', method: 'POST', pathSuffix: 'events', rawBody: true }] as const;
const GUEST = { id: 7, name: 'Sam Example' };

/** Posts one signed event over a real socket. */
const post = (url: string, request: ReturnType<typeof signed>) =>
  send(url, {
    method: 'POST',
    headers: { ...(request.headers as Record<string, string>), 'content-type': 'application/json' },
    body: request.rawBody as Buffer,
  });

describe('the routes of a joiner (J3.102)', () => {
  it('listed joiners get their routes, nothing else changes', async () => {
    const rig = hostedRig();
    const { heard, botId } = await rig.inside();
    const phone = fakeInstance('phone');
    const [phoneRoute, listed, other] = [newRouteId(), newRouteId(), newRouteId()];
    const bindings: Record<string, { scopeId: string; adapterId: string }> = {
      [phoneRoute]: { scopeId: 'studio', adapterId: FAKE_ADAPTER.adapterId },
      [listed]: { scopeId: 'studio', adapterId: MEET_HOSTED_ID },
      [other]: { scopeId: 'annex', adapterId: MEET_HOSTED_ID },
    };
    const resolver = async (scopeId: string) =>
      scopeId === 'studio'
        ? ({ ok: true, adapterId: FAKE_ADAPTER.adapterId, instance: phone } as const)
        : ({ ok: false, reason: 'not configured' } as const);
    let inMeeting = true;
    const server = await mountedServer({
      adapters: [FAKE_ADAPTER, { adapterId: MEET_HOSTED_ID, capability: CHANNEL, routes: ROUTES }],
      resolveBinding: async (routeId) => bindings[routeId],
      resolve: channelAwareResolve(
        resolver,
        () => undefined,
        (scopeId, id) => (inMeeting && scopeId === 'studio' && id === MEET_HOSTED_ID ? rig.joiner : undefined),
      ),
    });
    const event = () => signed(said(botId, GUEST, 'Good morning', 1), { at: rig.now(), id: 'msg-routes' });

    expect((await post(`${server.url}/hooks/${listed}/events`, event())).status).toBe(204);
    await rig.pass(1_000);
    expect(heard).toHaveLength(1);
    const refused = await post(`${server.url}/hooks/${other}/events`, event());
    expect([refused.status, refused.body]).toEqual([404, PUBLIC_NOT_FOUND_BODY]);
    // Only what it declares.
    expect((await send(`${server.url}/hooks/${listed}/events`)).status).toBe(404);
    expect((await post(`${server.url}/hooks/${listed}/voice`, event())).status).toBe(404);

    const toPhone = await send(`${server.url}/hooks/${phoneRoute}/voice`, { method: 'POST', body: 'a=1' });
    expect([toPhone.status, toPhone.body]).toEqual([200, 'handled by phone']);

    // In no meeting there is nobody to hear it, and nothing is created to find out.
    inMeeting = false;
    expect((await post(`${server.url}/hooks/${listed}/events`, event())).status).toBe(404);
  });

  it('the running service hears a meeting through the public address, and the bot is told that address', async () => {
    h = await hostedHome();
    await h.addHosted();
    const service = await h.open();
    // No phone is set up: the hosted bot alone is a reason to listen, and for this receptionist only.
    expect(service.answering).toEqual([SLUG]);
    expect(routedAdapters(h.registry).map(({ adapterId }) => adapterId)).toContain(MEET_HOSTED_ID);
    const publicUrl = service.publicUrl as string;
    expect(publicUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);

    const joined = await h.run(['meetings', 'join', SLUG, '--json'], {
      confirm: true,
      isTerminal: true,
      ask: async () => LINK,
    });
    expect(joined.err).toBe('');
    await expect.poll(() => h?.bot.bots.length).toBe(1);
    const bot = h.bot.bots[0] as (typeof h.bot.bots)[number];
    const [endpoint] = (bot.body.recording_config as { realtime_endpoints: { url: string }[] }).realtime_endpoints;
    const address = endpoint?.url as string;
    expect(address).toMatch(new RegExp(`^${PUBLIC_URL}/hooks/[^/]+/events$`));

    const at = () => Math.floor(Date.now() / 1000);
    const local = address.replace(PUBLIC_URL, publicUrl);
    const line = said(bot.id, GUEST, 'Who is taking notes today', 1);
    await expect.poll(async () => (await post(local, signed(line, { at: at() }))).status).toBe(204);
    expect((await post(local, signed(line, { at: at(), signature: 'v1,AAAA' }))).status).toBe(401);
    expect(h.printed()).not.toContain(HOSTED_KEY);

    await service.close();
    expect(bot.left).toBe(true);
  }, 60_000);
});
