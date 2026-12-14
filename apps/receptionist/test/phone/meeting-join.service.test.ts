// Dialling into a meeting in the running service: the stored carrier account, the number, the public
// route and the meeting settings reach the phone channel without anything being set up for it, and a
// settings change in the middle of a meeting leaves the meeting alone (J3.42, J3.136 over the real wiring).
import { afterEach, describe, expect, it } from 'vitest';
import { meetingDialFinding } from '../../src/phone/meeting-dial.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { findAll } from '../support/fake-carrier.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { BRIDGE_NUMBER, callStartedBy } from '../support/fake-meeting-dial.js';
import { SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, until } from '../support/live-phone.js';
import { DIGITS } from './meeting-rig.js';

const reply = (say: string) => ({ say, action: null, facts: {} });

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const stateOf = async (id: string): Promise<string> =>
  (await (phone as LivePhone).api('meetings.show', { slug: SLUG, id })).body.data.meeting.state;

describe('a dial-in join in the running service', () => {
  it('uses what is stored, and survives a settings change', { timeout: 30_000 }, async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    const set = async (key: string, value: string) => {
      const run = await h.run(['settings', 'set', SLUG, key, value], { confirm: true });
      if (run.err !== '') throw new Error(run.err);
    };
    await set('meetings.dial_in.settle_seconds', '1');
    await set('meetings.max_minutes', '20');
    h.script([reply('Hello. What is the meeting about?'), reply('Thank you, noted.')]);

    const joined = await phone.confirmed('meetings.join', { slug: SLUG, way_in: `${BRIDGE_NUMBER},,${DIGITS}` });
    expect(joined.body.error, JSON.stringify(joined.body)).toBeUndefined();
    const { id } = joined.body.data as { id: string };
    await waitFor(() => h.twilio.calls('call.create').length === 1);
    const [placed] = h.twilio.calls('call.create');
    const bought = String(h.twilio.calls('incoming.create')[0]?.data.PhoneNumber);
    expect(placed?.data).toMatchObject({ To: BRIDGE_NUMBER, From: bought, TimeLimit: 20 * 60 + 300 + 60 });

    const call = callStartedBy(carrier, placed);
    const relay = await call.pickUp();
    await waitFor(() => relay.spoken().length === 1);
    expect(relay.spoken()[0]).toMatch(/an AI assistant answering for/);
    await until(async () => (await stateOf(id)) === 'in_meeting');

    // The change builds a new phone channel with the next request; the meeting stays with its own.
    await set('meetings.max_minutes', '25');
    const inbound = await carrier.call();
    expect(inbound.relayNode).toBeDefined();
    await call.call?.say('Hi, we are about to start.');
    expect(relay.spoken().at(-1)).toBe('Hello. What is the meeting about?');

    // As a carrier does: once the last line was said it asks what is next, and is told to hang up.
    const leaving = phone.api('meetings.leave', { slug: SLUG, id });
    await waitFor(() => relay.sent.some((message) => message.type === 'end'));
    const next = await call.call?.sessionEnded();
    expect(next?.twiml && findAll(next.twiml, 'Hangup')).toHaveLength(1);
    expect((await leaving).status).toBe(200);
    expect((await call.status('completed')).status).toBe(204);
    expect(await stateOf(id)).toBe('ended');
    expect(h.printed()).not.toContain('4815162342');
    // The caller of the second call gives up, so that nothing is left to wait for.
    await inbound.connect();
    await inbound.hangUp();
  });

  it('doctor says why it is not offered', () => {
    const held = { accountSid: true, authToken: true };
    const document = defaultSettings();
    // No phone channel: nothing to say.
    expect(meetingDialFinding(SLUG, document, held)).toBeUndefined();

    const withPhone = {
      ...document,
      adapters: {
        ...document.adapters,
        numbers: { id: 'numbers.twilio', settings: {} },
        channel: { id: 'channel.phone-twilio', settings: { numberE164: '+14155550100' } },
      },
    };
    expect(meetingDialFinding(SLUG, withPhone, held)).toBeUndefined();
    expect(meetingDialFinding(SLUG, withPhone, { accountSid: false, authToken: true })).toEqual({
      level: 'note',
      message: `${SLUG}: meetings: it cannot dial into a meeting, because the carrier account of its number is not stored.`,
      fix: `Run cardea settings wizard ${SLUG} phone.`,
    });
    const byo = { ...withPhone.adapters, numbers: { id: 'numbers.byo', settings: {} } };
    expect(meetingDialFinding(SLUG, { ...withPhone, adapters: byo }, held)?.message).toContain(
      'its number is not on a carrier account Cardea holds',
    );
    const noNumber = { ...withPhone.adapters, channel: { id: 'channel.phone-twilio', settings: {} } };
    expect(meetingDialFinding(SLUG, { ...withPhone, adapters: noNumber }, held)?.message).toContain(
      'it has no phone number yet',
    );
  });
});
