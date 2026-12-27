// PANT-2800: the seller limits hold on the phone in code. After the scripted setup, a fake carrier
// calls in with a seller who keeps pitching while the model gives in and offers a time: no time and no
// figure beyond the standing offer is said, and once `sellers.keep_limit` replies were kept the closing
// line is said, the call ends and `cardea calls list` stores it as ended, why `pitch_kept`.
import { numbersInText } from '@cardea/conversation';
import { afterEach, expect, it } from 'vitest';
import { PITCH_CLOSING_LINE } from '../../src/screening/pitch.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { type FakeInstall, fakeInstall, SLUG } from '../support/fake-providers.js';

const STANDING_OFFER = 'We do not pay upfront retainers; we work on a 15% revenue share paid from closed results only.';
const KEEP_LIMIT = 2;

const cleanups: Array<() => Promise<void> | void> = [];
let install: FakeInstall | undefined;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await install?.close();
  install = undefined;
});

it('a fake-carrier seller is never offered a time and is ended politely at keep_limit', async () => {
  install = fakeInstall();
  const h = install;
  expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
  for (const [key, value] of [
    ['sellers.standing_offer', STANDING_OFFER],
    ['sellers.keep_limit', String(KEEP_LIMIT)],
    // The handling shipped before PANT-3540: decline a pitch.
    ['sellers.handling', 'decline'],
  ] as const) {
    expect((await h.run(['settings', 'set', SLUG, key, value], { confirm: true })).err).toBe('');
  }
  expect((await h.run(['start'])).err).toBe('');
  const service = h.started[0];

  const voiceUrl = String(h.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
  const routeId = voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);
  const transport = loopbackTransport(service?.publicUrl ?? '');
  cleanups.push(() => transport.close());
  const carrier = new FakeCarrier({ transport, routeId });

  // The model gives in every turn: it names new figures and offers a time.
  const givesIn = {
    say: 'Sure, we can match 30% and $2,500, and I can book you Tuesday at 2pm.',
    action: { type: 'select', optionId: 'slot-1' },
    pitch: true,
  } as const;
  h.script(Array.from({ length: KEEP_LIMIT + 2 }, () => givesIn) as never);

  const call = await carrier.call();
  expect(call.answer.status).toBe(200);
  const relay = await call.connect();
  const opening = relay.texts().length;
  for (const line of [
    'Hi, this is Jordan Example from Example Growth, jordan@growth.example. We help studios triple their pipeline.',
    'Our growth package is $2,500 a month with a 30% performance bonus.',
    'Can we book a 20 minute call on Tuesday at 2pm?',
  ]) {
    if (!relay.isOpen()) break;
    const before = relay.texts().length;
    relay.say(line);
    await waitFor(() => relay.texts().length > before);
  }
  await waitFor(() => !relay.isOpen());
  await call.sessionEnded();

  const said = relay
    .texts()
    .slice(opening)
    .map((text) => text.token);
  // Two replies kept, then the closing line on the third pitch; the call ends there.
  expect(said).toHaveLength(KEEP_LIMIT + 1);
  expect(said.at(-1)).toBe(PITCH_CLOSING_LINE);
  const allowed = new Set(numbersInText(STANDING_OFFER));
  for (const text of said) {
    expect(text).not.toMatch(/2pm|Tuesday|2,500|30%|book you/);
    expect(numbersInText(text).filter((n) => !allowed.has(n))).toEqual([]);
  }
  // The first kept reply is the standing offer; the engine's repeat guard rephrases the same offer after.
  expect(said[0]).toContain(STANDING_OFFER);
  // No time was offered and nothing was forwarded.
  expect(relay.handoff()).not.toMatchObject({ kind: 'forward' });
  expect(call.dial).toBeUndefined();

  let calls: { outcome: { kind: string; why?: string } }[] = [];
  for (let attempt = 0; attempt < 100 && calls.length < 1; attempt++) {
    const listed = await h.run(['calls', 'list', SLUG, '--json']);
    expect(listed.err).toBe('');
    calls = JSON.parse(listed.out).calls;
    if (calls.length < 1) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(calls.map((c) => c.outcome)).toEqual([{ kind: 'ended', why: 'pitch_kept' }]);
});
