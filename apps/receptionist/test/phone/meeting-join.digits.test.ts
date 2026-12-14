// J3.43: the meeting id and the passcode go out as tones, in order and with their pauses; anything that
// is not a tone or a pause stops the join before a call; the digits are written down nowhere.
import { describe, expect, it } from 'vitest';
import { BRIDGE_NUMBER } from '../support/fake-meeting-dial.js';
import { DIGITS, dialRig, SETTLE_SECONDS, settle, TARGET } from './meeting-rig.js';

describe('joining a meeting by phone: the tones (J3.43)', () => {
  it('meeting id and passcode as tones', async () => {
    const rig = dialRig();
    const joining = rig.join();
    await settle();
    const call = rig.twilio.last();
    const answered = await call.answer();
    // The bridge has just answered: one second, then the id, two commas of two seconds each, the passcode.
    expect(call.tones).toBe('W0000000000#WWWW4815162342#');
    // The tones end before the relay opens, and nothing is said over them.
    expect(answered.answer.twiml?.children.map((node) => node.name)).toEqual(['Play', 'Connect']);
    expect(answered.relayNode?.attrs.welcomeGreeting).toBeUndefined();
    // The same answer for a repeated request, so a retry of the carrier sends the tones once.
    const first = answered.answer.body;
    expect((await call.answer()).answer.body).toBe(first);

    await call.connect();
    await rig.elapse(SETTLE_SECONDS * 1000 + 500);
    expect((await joining.done).state).toBe('joined');
    await rig.stop();

    // The digits are in the instructions to the carrier and nowhere else.
    expect(JSON.stringify(rig.twilio.http.requests)).not.toContain('4815162342');
    expect(rig.traces()).not.toContain('4815162342');
    expect(rig.traces()).not.toContain('0000000000#');
  });

  it.each(['1234;56', '12 34', '+123', '1234p', 'W123', '<Play/>', '123&x=1', '', '1'.repeat(65)])(
    'refuses %j before any call',
    async (digits) => {
      const rig = dialRig();
      const target = { ...TARGET, dialIn: { e164: BRIDGE_NUMBER, digits } };
      expect(rig.channel.canJoin(target)).toBe(false);
      expect(await rig.join(target).done).toEqual({ state: 'failed', reason: 'bad_target' });
      expect(rig.twilio.http.requests).toEqual([]);
      await rig.stop();
    },
  );

  it('takes every tone and both ways to write a pause', async () => {
    const rig = dialRig();
    rig.join({ ...TARGET, dialIn: { e164: BRIDGE_NUMBER, digits: '*12w34,#' } });
    await settle();
    await rig.twilio.last().answer();
    expect(rig.twilio.last().tones).toBe('W*12w34WW#');
    await rig.stop();
    expect(DIGITS).toContain(',,');
  });
});
