// PANT-4256: getting into a meeting by its phone number over a Plivo line. One bounded call, the digits before the
// stream, a wait until the bridge is through, and the keys it asks for again. Scripted bridge, no network.
import { describe, expect, it } from 'vitest';
import type { JoinResult } from '../../src/contracts/index.js';
import { TEST_PUBLIC_URL, TEST_ROUTE_ID } from '../support/fake-carrier.js';
import {
  ADMIT_WAIT_SECONDS,
  BRIDGE_NUMBER,
  DIAL_IN,
  MAX_MINUTES,
  OWN_NUMBER,
  plivoRig,
  SETTLE_SECONDS,
  settle,
  TARGET,
} from './plivo-meeting-rig.js';

describe('dialling into a meeting on Plivo (PANT-4256)', () => {
  it('one bounded call from its own number, the digits, then the stream', async () => {
    const rig = plivoRig();
    const joining = rig.join();
    await settle();
    expect(rig.calls).toHaveLength(1);
    const call = rig.last();
    expect(call.from).toBe(OWN_NUMBER.slice(1));
    expect(call.to).toBe(BRIDGE_NUMBER.slice(1));
    expect(call.url).toBe(`${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}/meeting`);
    expect(call.limits).toEqual({
      ringSeconds: 30,
      cutSeconds: MAX_MINUTES * 60 + ADMIT_WAIT_SECONDS + 60,
      detectMachine: false,
    });
    const answer = await call.answer();
    // A second first, two for a comma, and the stream only after the last tone.
    expect(call.tones).toBe('W0000000000#WWWW4815162342#');
    expect(answer.indexOf('<DTMF')).toBeLessThan(answer.indexOf('<Stream'));
    expect(answer).toMatch(/<\/Stream><Hangup\/><\/Response>$/);
    // The same question again gets the same answer: Plivo asks twice when the first got lost.
    expect(await call.answer()).toBe(answer);

    await call.connect();
    await rig.elapse(SETTLE_SECONDS * 1000 - 1000);
    expect(joining.state.result).toBeUndefined();
    await rig.elapse(1500);
    expect(joining.state.result).toMatchObject({ state: 'joined' });
    expect(joining.state.ids).toEqual([call.request, call.uuid]);
    expect(rig.counted()).toBe(1);
    await rig.stop();
    expect(rig.ended).toEqual([`call:${call.uuid}`]);
    expect(rig.counted()).toBe(0);
  });

  it('waits until the bridge is done talking, and says nothing over it', async () => {
    const rig = plivoRig();
    const { state } = rig.join();
    await settle();
    await rig.last().pickUp();
    await rig.elapse(SETTLE_SECONDS * 1000 - 1000);
    await rig.last().says('There are 3 participants in the meeting.');
    await rig.elapse(1500);
    expect(state.result).toBeUndefined();
    expect(rig.spoken).toEqual([]);
    await rig.elapse(1000);
    expect(state.result).toMatchObject({ state: 'joined' });
    await rig.stop();
  });

  it('answers what the bridge asks for again: the id, the code, a name, a key', async () => {
    const rig = plivoRig();
    const { state } = rig.join();
    await settle();
    const call = rig.last();
    await call.pickUp();
    await call.says('Please enter your meeting ID followed by pound.');
    await call.says('Please enter the meeting passcode followed by pound.');
    expect(call.pressed).toEqual(['0000000000#', '4815162342#']);
    await call.says('Please say your name after the tone, then press pound.');
    await settle();
    expect(rig.spoken).toEqual([TARGET.displayName]);
    expect(call.pressed).toHaveLength(3);
    await rig.elapse(SETTLE_SECONDS * 1000 + 500);
    expect(state.result).toMatchObject({ state: 'joined' });
    // Whatever else it asks for, it is pressed a few times and no more.
    expect(call.pressed.every((keys) => /^[\d*#]+$/.test(String(keys)))).toBe(true);
    await rig.stop();
  });

  it('a passcode it refuses and asks for again: it is not in before the bridge had time to refuse that too', async () => {
    const rig = plivoRig();
    const { state } = rig.join();
    await settle();
    const call = rig.last();
    await call.pickUp();
    await call.says('The passcode you entered is not valid. Please enter the meeting passcode followed by pound.');
    expect(call.pressed).toEqual(['4815162342#']);
    // A machine that needs its time to answer: longer than the usual wait, and nothing is said to it.
    await rig.elapse(SETTLE_SECONDS * 1000 + 3_000);
    expect(state.result).toBeUndefined();
    await call.says('The passcode you entered is not valid. Goodbye.');
    await rig.elapse(16_000);
    expect(state.result).toEqual({ state: 'failed', reason: 'bad_target' });
    expect(rig.spoken).toEqual([]);
    await rig.stop();

    // The passcode by itself, refused in two sentences each time: one more try, and no third.
    const twice = plivoRig();
    const third = twice.join();
    await settle();
    await twice.last().pickUp();
    for (let i = 0; i < 2; i += 1) {
      await twice.last().says('The passcode you entered is not valid.');
      await twice.last().says('Please enter the meeting passcode followed by pound.');
    }
    await twice.elapse(1_000);
    expect(third.state.result).toEqual({ state: 'failed', reason: 'bad_target' });
    expect(twice.last().pressed).toEqual(['4815162342#']);
    await twice.stop();

    // Taken the second time: it is in once that time went by.
    const taken = plivoRig();
    const second = taken.join();
    await settle();
    await taken.last().pickUp();
    await taken.last().says('The passcode you entered is not valid.');
    await taken.last().says('Please enter the meeting passcode followed by pound.');
    await taken.elapse(SETTLE_SECONDS * 1000 + 500);
    expect(second.state.result).toBeUndefined();
    await taken.elapse(7_000);
    expect(second.state.result).toMatchObject({ state: 'joined' });
    await taken.stop();
  });

  it('digits it does not take end the call, and the operator reads that the digits are wrong', async () => {
    const rig = plivoRig();
    const { state } = rig.join();
    await settle();
    await rig.last().pickUp();
    await rig.last().says('The meeting ID you entered is not valid.');
    await rig.elapse(16_000);
    expect(state.result).toEqual({ state: 'failed', reason: 'bad_target' });
    expect(rig.last().ended).toBe(true);
    await rig.stop();
  });

  it('waits for the host up to the set time, and then says that nobody let it in', async () => {
    const rig = plivoRig();
    const run = rig.runner.start({ meetingId: 'meeting-0000-0002', source: { eventUid: 'e' }, target: DIAL_IN });
    let result: unknown;
    void run.done.then((how) => {
      result = how;
    });
    await settle();
    const call = rig.last();
    await call.pickUp();
    await call.says('Please wait for the host to start this meeting.');
    expect(rig.events.map(({ data }) => data.state)).toContain('waiting');
    await rig.pass((ADMIT_WAIT_SECONDS - 30) * 1000);
    expect(result).toBeUndefined();
    await rig.pass(40_000);
    expect(result).toMatchObject({ reason: 'not_admitted' });
    expect(call.ended).toBe(true);
    expect(rig.calls).toHaveLength(1);
    await rig.stop();
  });

  it('the host comes: it is in', async () => {
    const rig = plivoRig();
    const { state } = rig.join();
    await settle();
    await rig.last().pickUp();
    await rig.last().says('The host has not arrived yet.');
    await rig.pass(3 * 60_000);
    expect(state).toMatchObject({ waiting: 1 });
    expect(state.result).toBeUndefined();
    await rig.last().says('The host has joined.');
    expect(state.result).toMatchObject({ state: 'joined' });
    await rig.stop();
  });

  const cases: [string, Parameters<typeof plivoRig>[0], { full?: boolean; down?: boolean }, JoinResult][] = [
    ['a number in a country that is not allowed', { allowedCountries: ['DE'] }, {}, refused('number_not_allowed')],
    ['nobody to hear and speak', { deaf: true }, {}, failed('provider_error')],
    ['Plivo is down', {}, { down: true }, failed('provider_error')],
    ['Plivo has as many calls as it takes', {}, { full: true }, failed('no_line_free')],
  ];
  it.each(cases)('%s: no call', async (_what, opts, answers, result) => {
    const rig = plivoRig(opts);
    Object.assign(rig.answers, answers);
    expect(await rig.join().done).toEqual(result);
    expect(rig.calls).toEqual([]);
    expect(rig.counted()).toBe(0);
    await rig.stop();
  });

  it('no free line: it looks again for two minutes, and takes one that comes free', async () => {
    let free = false;
    const asked: boolean[] = [];
    const lineFree = async (lastCall: boolean) => {
      asked.push(lastCall);
      return free;
    };
    const rig = plivoRig({ lineFree });
    const late = rig.join(TARGET, { lastCall: true });
    await rig.pass(60_000, 5_000);
    expect(late.state.result).toBeUndefined();
    free = true;
    await rig.pass(10_000, 5_000);
    expect(rig.calls).toHaveLength(1);
    expect(asked.every(Boolean)).toBe(true);
    await rig.joiner.leave('meeting-0000-0001', 'operator');

    free = false;
    const never = rig.join();
    await rig.pass(130_000, 5_000);
    expect(never.state.result).toEqual({ state: 'failed', reason: 'no_line_free' });
    expect(rig.calls).toHaveLength(1);
    await rig.stop();
  });

  it('nobody answers: unreachable, and the ringing call is taken back', async () => {
    const rig = plivoRig();
    const { state } = rig.join();
    await rig.pass(60_000, 5_000);
    expect(state.result).toEqual({ state: 'failed', reason: 'unreachable' });
    expect(rig.ended).toEqual([`request:${rig.last().request}`]);
    await rig.stop();
  });

  it('only Plivo is answered, only about a call of its own, and only its stream is taken', async () => {
    const rig = plivoRig();
    rig.join();
    await settle();
    const call = rig.last();
    expect((await call.post({ Event: 'StartApp' }, 'wrong'))?.status).toBe(403);
    expect((await call.post({ Event: 'StartApp', From: '14155550177' }))?.status).toBe(403);
    // A call nobody placed gets an end and no digits.
    const other = await call.post({
      Event: 'StartApp',
      CallUUID: '00000000-0000-4000-8000-000000000001',
      RequestUUID: '00000000-0000-4000-8000-000000000002',
    });
    expect(other?.body).toBe('<Response><Hangup/></Response>');
    await call.answer();
    await call.connect('ticket=guessed');
    expect(call.streaming).toBe(false);
    await rig.stop();
    // Neither the number nor the digits are written down anywhere.
    for (const secret of ['0000000000', '4815162342', BRIDGE_NUMBER.slice(1)])
      expect(rig.traces()).not.toContain(secret);
  });
});

function failed(reason: 'provider_error' | 'no_line_free'): JoinResult {
  return { state: 'failed', reason };
}
function refused(reason: 'number_not_allowed'): JoinResult {
  return { state: 'refused', reason };
}
