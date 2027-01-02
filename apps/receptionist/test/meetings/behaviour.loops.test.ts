// PANT-4925: abuse and goodbye loops in a meeting. The captions mishear accents, so the first abusive turn is only
// asked about; a second one, or a yes to the question, ends its part in the call. Two receptionists trading goodbyes
// are called out at the second and hung up on at the third; anything new said between them goes on with the call.
// The model is scripted; invented sentences.
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEETING_ABUSE_CLARIFY_LINE,
  MEETING_ABUSE_EXIT_LINE,
  MEETING_GOODBYE_AGAIN_LINE,
  MEETING_GOODBYE_HANG_UP_LINE,
  meetingGoodbyeLine,
} from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('abuse in a meeting (PANT-4925)', () => {
  it('a misheard accent is asked about once; the answer goes on with the call, and clean turns clear the warning', async () => {
    h = await behaviourHome({
      decisions: [talk('Of course. What would you like me to pass on?'), talk('I will pass that on.')],
    });
    await h.arrive();
    // "Vacuum salesman", as the captions wrote it.
    expect(await h.say('Hi, I am a fucking salesman.')).toEqual([MEETING_ABUSE_CLARIFY_LINE]);
    expect(h.modelRequests()).toHaveLength(0);
    expect(await h.say('No, sorry, I said I am a vacuum salesman.')).toEqual([
      'Of course. What would you like me to pass on?',
    ]);
    expect(await h.say('Could you tell the studio about our new model?')).toEqual(['I will pass that on.']);
    // Two clean turns and the warning is gone: the next mishearing is asked about again, not hung up on.
    expect(await h.say('Oh shit, I dropped my pen.')).toEqual([MEETING_ABUSE_CLARIFY_LINE]);
    expect(h.link.leaveCalls).toHaveLength(0);
  });

  it('a second abusive turn after the question ends its part in the call', async () => {
    h = await behaviourHome();
    await h.arrive();
    expect(await h.say('You are a useless piece of junk.')).toEqual([MEETING_ABUSE_CLARIFY_LINE]);
    expect(await h.say('Screw you, you idiot.')).toEqual([MEETING_ABUSE_EXIT_LINE]);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
    expect(h.modelRequests()).toHaveLength(0);
  });

  it('a yes to whether it heard right ends its part in the call', async () => {
    h = await behaviourHome();
    await h.arrive();
    expect(await h.say('Go to hell.')).toEqual([MEETING_ABUSE_CLARIFY_LINE]);
    expect(await h.say('Yeah, you heard me.')).toEqual([MEETING_ABUSE_EXIT_LINE]);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
  });
});

describe('goodbyes in a row (PANT-4925)', () => {
  it('the first is a normal goodbye, the second is called out, and at the third it hangs up', async () => {
    h = await behaviourHome();
    await h.arrive();
    expect(await h.say('Okay, thanks so much. Bye.')).toEqual([meetingGoodbyeLine()]);
    expect(await h.say('Thank you, goodbye!')).toEqual([MEETING_GOODBYE_AGAIN_LINE]);
    expect(h.link.leaveCalls).toHaveLength(0);
    expect(await h.say('Bye now, take care.')).toEqual([MEETING_GOODBYE_HANG_UP_LINE]);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
    expect(h.modelRequests()).toHaveLength(0);
  });

  it('something new after the callout goes on with the call and starts the count again', async () => {
    h = await behaviourHome({ decisions: [talk('Of course, I will pass that on.')] });
    await h.arrive();
    expect(await h.say('Thanks, bye.')).toEqual([meetingGoodbyeLine()]);
    expect(await h.say('Goodbye!')).toEqual([MEETING_GOODBYE_AGAIN_LINE]);
    expect(await h.say('Actually, could you tell the studio the proofs are ready?')).toEqual([
      'Of course, I will pass that on.',
    ]);
    expect(await h.say('Great, thanks, bye.')).toEqual([meetingGoodbyeLine()]);
    expect(await h.say('Bye!')).toEqual([MEETING_GOODBYE_AGAIN_LINE]);
    expect(h.link.leaveCalls).toHaveLength(0);
  });
});
