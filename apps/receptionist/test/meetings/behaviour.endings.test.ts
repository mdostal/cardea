// PANT-3323: how a meeting ends. "Wait" holds back a request to leave once, not for ever. Hosting, one guest's
// goodbye ends the call for everybody only when nobody else is left or one of the others agrees. It says that it
// ends the call only where it can. On a phone dial-in it leaves soon after its leaving line. The model is scripted.
import { afterEach, describe, expect, it } from 'vitest';
import { CLOSING_QUIET_MS, LEAVING_HOLD_MS } from '../../src/meetings/behaviour/behaviour.js';
import {
  MEETING_CLOSING_LINE,
  MEETING_END_FOR_ALL_QUESTION,
  MEETING_STILL_HERE_LINE,
  meetingLeavingLine,
} from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, NAMES, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const GOODBYE = { say: 'Goodbye!', action: { type: 'end', reason: 'caller_request' } } as const;
const LEAVING = meetingLeavingLine(NAMES.receptionistName);

describe('how a meeting ends (PANT-3323)', () => {
  it('"wait" holds back a request to leave once; the next request it goes on', async () => {
    h = await behaviourHome();
    await h.arrive();
    expect(await h.say('Please leave the meeting.')).toEqual([LEAVING]);
    expect(await h.say('Wait, one more thing.')).toEqual([MEETING_STILL_HERE_LINE]);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(h.link.leaveCalls).toHaveLength(0);

    expect(await h.say('Please leave the meeting now.')).toEqual([LEAVING]);
    expect(await h.say('Wait, hold on.')).toEqual([]);
    expect(h.media().interrupts).toBe(0);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
  });

  it('hosting, a goodbye with others still there asks them, and only their yes ends it for everybody', async () => {
    h = await behaviourHome({
      settings: { 'meetings.stance': 'host' },
      decisions: [GOODBYE, talk('Of course.'), { ...GOODBYE, say: 'Take care.' }, { ...GOODBYE, say: 'See you.' }],
    });
    h.hosting();
    await h.arrive();
    h.media().people(2);
    const asked = (await h.say('Example Studio, I have to go, bye.', 'Riley')).join(' ');
    expect(asked).toContain(MEETING_END_FOR_ALL_QUESTION);
    expect(asked).not.toContain(MEETING_CLOSING_LINE);
    // Whoever said goodbye agreeing is not the others agreeing, and quiet is no yes.
    expect(await h.say('Yes, thanks.', 'Riley')).toEqual(['Of course.']);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(h.link.leaveCalls).toHaveLength(0);

    expect((await h.say('Example Studio, bye now.', 'Riley')).join(' ')).toContain(MEETING_END_FOR_ALL_QUESTION);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(h.link.leaveCalls).toHaveLength(0);

    expect((await h.say('Example Studio, I really must go.', 'Riley')).join(' ')).toContain(
      MEETING_END_FOR_ALL_QUESTION,
    );
    await h.say('Yes, go ahead.', 'Sam');
    expect(await h.over()).toEqual(['ended', 'asked_to_end']);
    expect(h.link.leaveCalls.map(({ reason }) => reason)).toEqual(['asked_to_end']);
  });

  it('hosting where it cannot end the call for everybody, a model end only leaves, without saying it ends the call', async () => {
    h = await behaviourHome({ settings: { 'meetings.stance': 'host' }, decisions: [GOODBYE] });
    await h.arrive();
    await h.say('That concludes the review.');
    expect(h.spoken().join(' ')).not.toContain(MEETING_CLOSING_LINE);
    expect((await h.over())?.[0]).toBe('ended');
    expect(h.link.leaveCalls.map(({ reason }) => reason)).not.toContain('asked_to_end');
  });

  it('on a phone dial-in, asked to leave, "wait" has its quiet and the line closes soon after', async () => {
    h = await behaviourHome();
    h.link.script({ state: 'joined', media: 'runtime' });
    Object.assign(h.link.abilities, { reports_participants: false, labels_speakers: false });
    await h.arrive();
    expect(await h.say('Please leave the meeting.')).toEqual([LEAVING]);
    await h.pass(CLOSING_QUIET_MS);
    expect(h.link.leaveCalls).toHaveLength(0);
    await h.pass(LEAVING_HOLD_MS - CLOSING_QUIET_MS - 3_000);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
  });
});
