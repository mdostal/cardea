// PANT-3653: where a caller is put through, on the stored phone path of the running service, with a signed-in
// browser that takes notifications. By default the phone rings; with `app_then_phone` the browser is asked
// for the wait and then the phone rings; with `app` a message is taken and no phone rings.
import { afterEach, describe, expect, it } from 'vitest';
import { createUiSession, setUiSessionPush } from '../../src/home/token.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { FORWARD_NUMBER, SLUG } from '../support/fake-providers.js';
import { createFakePushService } from '../support/fake-push.js';
import { type LivePhone, livePhone, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const WAIT_SECONDS = 5;

/** A caller who asked for the operator, with a browser subscribed and `handover.ring` as given. */
async function asked(ring?: string) {
  const pushes = createFakePushService();
  const p = await livePhone({ pushFetch: pushes.fetch });
  phone = p;
  const { token, session } = createUiSession(p.h.home, { receptionists: [SLUG], device: 'Test', remember: false });
  expect((await p.api('ui.push.key', {}, token)).status).toBe(200);
  expect(setUiSessionPush(p.h.home, session.id, pushes.subscribe())).toBe(true);
  const set = async (key: string, value: string) =>
    expect((await p.api('settings.set', { slug: SLUG, key, value })).status).toBe(200);
  await set('handover.wait_seconds', String(WAIT_SECONDS));
  if (ring !== undefined) await set('handover.ring', ring);
  p.h.script([
    {
      say: 'I will put you through.',
      facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'the book design proofs' },
      action: { type: 'forward', targetId: 'operator' },
    },
  ]);
  const call = await p.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await until(async () => (await p.live()).length === 1);
  const id = (await p.live())[0]?.session_id ?? '';
  const at = Date.now();
  relay.say('I am Riley Sample from Example Publishing, it is about the book design proofs. Please put me through.');
  const handovers = () =>
    pushes.sent.map((push) => pushes.decrypt(push) as { kind: string }).filter((push) => push.kind === 'handover');
  const states = async () =>
    (await p.events(id)).events.filter((e) => e.type === 'handover.state').map((e) => e.data.state);
  return { p, call, relay, at, handovers, states };
}

describe('where a caller is put through', () => {
  it('by default the phone rings, though a browser takes notifications', async () => {
    const { p, call, relay, handovers, states } = await asked();
    await waitFor(() => !relay.isOpen());
    await call.sessionEnded();
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'operator' });
    expect(call.dial?.number.text).toBe(FORWARD_NUMBER);
    expect(handovers()).toEqual([]);
    expect(await states()).toEqual([]);
    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    await call.bridgedCallEnds();
    await until(async () => (await p.live()).length === 0);
  });

  it('app_then_phone asks the browser for the wait, and then the phone rings', async () => {
    const { p, call, relay, at, handovers, states } = await asked('app_then_phone');
    await waitFor(() => relay.spoken().some((line) => line.startsWith('Please hold on while I fetch ')));
    await until(async () => handovers().length === 1);
    expect(relay.isOpen()).toBe(true);
    await waitFor(() => !relay.isOpen(), (WAIT_SECONDS + 20) * 1000);
    expect(Date.now() - at).toBeGreaterThanOrEqual(WAIT_SECONDS * 1000);
    expect(relay.spoken().at(-1)).toBe('Thank you. I am putting you through now.');
    await call.sessionEnded();
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'operator' });
    expect(call.dial?.number.text).toBe(FORWARD_NUMBER);
    expect(await states()).toEqual(['waiting', 'phone']);
    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    await call.bridgedCallEnds();
    await until(async () => (await p.live()).length === 0);
    const list = JSON.parse((await p.h.run(['calls', 'list', SLUG, '--json'])).out) as { calls: { outcome: object }[] };
    expect(list.calls[0]?.outcome).toMatchObject({ kind: 'forwarded', reached: 'yes' });
  });

  it('app takes a message when nobody answers there, and no phone rings', async () => {
    const { p, call, relay, handovers, states } = await asked('app');
    await until(async () => handovers().length === 1);
    await waitFor(
      () => relay.spoken().some((line) => line.includes('I can take a message instead.')),
      (WAIT_SECONDS + 20) * 1000,
    );
    expect(relay.isOpen()).toBe(true);
    expect(relay.handoff()).toBeUndefined();
    expect(await states()).toEqual(['waiting']);
    await call.hangUp();
    await until(async () => (await p.live()).length === 0);
  });
});
