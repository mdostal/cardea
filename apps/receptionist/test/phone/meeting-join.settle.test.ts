// J3.45: an answered call is not a joined meeting. `join` settles once the bridge has had its time to
// refuse, and never while it says it is waiting; until then nothing is spoken to it.
import { describe, expect, it } from 'vitest';
import type { MeetingJoinTarget } from '../../src/contracts/index.js';
import { dialRig, SETTLE_SECONDS, settle, TARGET } from './meeting-rig.js';

const SETTLE_MS = SETTLE_SECONDS * 1000;

/** A join whose call is answered and whose relay is open: the last tone has just been sent. */
async function atTheDoor(target: MeetingJoinTarget = TARGET) {
  const rig = dialRig();
  const joining = rig.join(target);
  await settle();
  const call = rig.twilio.last();
  const relay = await call.pickUp();
  return { rig, joining, call, relay };
}

describe('joining a meeting by phone: the settle gate (J3.45)', () => {
  it('joined means the bridge let it in', async () => {
    const { rig, joining, relay } = await atTheDoor();
    await rig.elapse(SETTLE_MS - 1000);
    expect(joining.state.settled).toBe(0);
    expect(relay.sent).toEqual([]);
    await rig.elapse(1500);
    expect(joining.state.result?.state).toBe('joined');
    await rig.elapse(5_000);
    expect(joining.state.settled).toBe(1);
    expect(joining.state.waiting).toBe(0);
    // Still nothing: the runner's conversation speaks first.
    expect(relay.sent).toEqual([]);
    await rig.stop();
  });

  it('the time counts from the last tone, however long the tones take', async () => {
    const rig = dialRig();
    const joining = rig.join();
    await settle();
    await rig.twilio.last().answer();
    // Twenty seconds of tones and pauses.
    await rig.elapse(20_000);
    expect(joining.state.settled).toBe(0);
    await rig.twilio.last().connect();
    await rig.elapse(SETTLE_MS - 1000);
    expect(joining.state.settled).toBe(0);
    await rig.elapse(1500);
    expect(joining.state.result?.state).toBe('joined');
    await rig.stop();
  });

  it('a waiting phrase keeps it outside until the bridge or a person lets it in', async () => {
    for (const lettingIn of ['You have joined the meeting.', 'Hello, who just joined us?']) {
      const { rig, joining, call, relay } = await atTheDoor();
      await call.bridgeSays('Please wait for the host to start this meeting.');
      expect(joining.state.waiting).toBe(1);
      await rig.elapse(4 * 60_000);
      await call.bridgeSays('Still waiting for the host.');
      await call.bridgeSays('This meeting is being recorded.');
      expect(joining.state.settled).toBe(0);
      expect(relay.sent).toEqual([]);

      await call.bridgeSays(lettingIn);
      expect(joining.state.result?.state, lettingIn).toBe('joined');
      expect(joining.state.settled).toBe(1);
      await rig.stop();
    }
  });

  it.each([
    ['zoom', 'The meeting ID you entered is not valid. Please try again.'],
    ['zoom', 'That passcode you entered is incorrect.'],
    ['google_meet', 'Sorry, I didn’t recognise that PIN.'],
    ['teams', 'Sorry, we cannot find a meeting with that ID.'],
    ['webex', 'The access code is not valid.'],
    ['unknown', 'Invalid passcode.'],
  ] as const)('%s: %s is a bad target', async (platform, says) => {
    const { rig, joining, call } = await atTheDoor({ ...TARGET, platform });
    await rig.elapse(2_000);
    await call.bridgeSays(says);
    expect(joining.state.result).toEqual({ state: 'failed', reason: 'bad_target' });
    await rig.elapse(SETTLE_MS * 2);
    expect(joining.state.settled).toBe(1);
    expect(rig.twilio.hangUps()).toBe(1);
    await rig.stop();
  });

  it.each(['This meeting is locked.', 'The meeting has ended. Goodbye.', 'This conference is full.'])(
    '%s is a refusal',
    async (says) => {
      const { rig, joining, call } = await atTheDoor();
      await call.bridgeSays(says);
      expect(joining.state.result).toEqual({ state: 'refused', reason: 'locked' });
      expect(rig.twilio.hangUps()).toBe(1);
      await rig.stop();
    },
  );

  it('a wrong passcode told after the waiting still ends the join', async () => {
    const { rig, joining, call } = await atTheDoor();
    await call.bridgeSays('You are in the waiting room.');
    await call.bridgeSays('The meeting has ended.');
    expect(joining.state.result).toEqual({ state: 'refused', reason: 'locked' });
    await rig.stop();
  });

  it('what is half heard decides nothing', async () => {
    const { rig, joining, call } = await atTheDoor();
    call.call?.relay?.say('The meeting is locked', { last: false });
    await settle(6);
    expect(joining.state.settled).toBe(0);
    await rig.elapse(SETTLE_MS + 500);
    expect(joining.state.result?.state).toBe('joined');
    await rig.stop();
  });
});
