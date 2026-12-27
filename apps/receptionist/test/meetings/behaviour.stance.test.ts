// PANT-2716: in a meeting the receptionist takes part instead of running a phone script at the room. It does
// not ask again what it asked in its last two turns, gives a fragment no reply of its own, stays when people
// say they are dropping off, answers a question about recording from its setting, says so when it went
// deaf, and reads a name back once. Placeholder names; the model is scripted.
import { afterEach, describe, expect, it } from 'vitest';
import { CLOSING_QUIET_MS, DEAF_NOTICE_MS } from '../../src/meetings/behaviour/behaviour.js';
import {
  MEETING_CLOSING_LINE,
  MEETING_DEAF_LINE,
  MEETING_STILL_HERE_LINE,
  meetingNameReadBack,
  meetingRecordingAnswer,
} from '../../src/meetings/behaviour/lines.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import {
  FILLERS_RULES_SUFFIX,
  HEAR_OUT_RULES_SUFFIX,
  MEETING_RULES_SUFFIX,
  MEETING_STANCE_RULES_SUFFIX,
  RULES_VERSION,
} from '../../src/screening/index.js';
import { type BehaviourHome, behaviourHome, NAMES, NOTES_ONLY, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** What the model was given as the party's words, turn by turn. */
const partyWords = (home: BehaviourHome): string[] =>
  home.modelRequests().map(({ input }) =>
    input.context
      .filter((part) => part.type === 'text' && part.origin === 'party')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join(' '),
  );

const GOODBYE = {
  say: 'Thank you for calling Example Studio. Goodbye!',
  action: { type: 'end', reason: 'caller_request' },
} as const;

describe('the receptionist takes part in a meeting (PANT-2716)', () => {
  it('takes part: the meeting rules of its own, no screening questions, no actions', async () => {
    h = await behaviourHome({
      settings: { 'meetings.stance': 'meeting' },
      decisions: [talk('Happy to help. What would you like to look at first?')],
    });
    await h.arrive();
    expect(h.spoken()[0]).toContain('How can I help');
    expect(h.spoken()[0]).not.toContain('Who is here');
    await h.say('What can you do?');
    const [request] = h.modelRequests();
    const rules = request?.input.rules.text ?? '';
    expect(rules.split('\n')[0]).toBe(
      `Rules version: ${RULES_VERSION}${MEETING_STANCE_RULES_SUFFIX}${FILLERS_RULES_SUFFIX}`,
    );
    expect(rules).toContain('taking part in a meeting');
    expect(rules).toContain('Do not ask the screening questions');
    expect(rules).not.toContain('Ask the screening questions listed in the operator settings one at a time');
    expect(JSON.stringify(request?.input.context)).toContain('No name is recorded');
    // A guest hears nobody out: the model is not asked what the caller brings (PANT-3540).
    expect(Object.keys((request?.schema as { shape?: object } | undefined)?.shape ?? {})).not.toContain('brings');
    expect(JSON.stringify(request?.input.context)).not.toContain('The caller is asking what you can do');

    // `meetings.stance` `screen` screens it as a call, with the rules of a call in a meeting.
    await h.leave();
    await h.set('meetings.stance', 'screen');
    h.script([talk('Thank you. Which company are you with?')]);
    await h.inviteAgain({ uid: 'event-0002@example.com' });
    await h.arrive();
    expect(h.spoken()[0]).toContain('Who is here');
    await h.say('Hello, we are here to go over the cover together.');
    const screened = h.modelRequests().at(-1)?.input.rules.text ?? '';
    // Screening a meeting hears a seller or a would-be partner out, as a call does (PANT-3540).
    expect(screened.split('\n')[0]).toBe(
      `Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}${MEETING_RULES_SUFFIX}${FILLERS_RULES_SUFFIX}`,
    );
    expect(screened).toContain('Ask the screening questions listed in the operator settings one at a time');
    const schema = h.modelRequests().at(-1)?.schema as { shape?: object } | undefined;
    expect(Object.keys(schema?.shape ?? {})).toContain('brings');
  });

  it('does not ask again what it asked in its last two turns, and a fragment gets no reply of its own', async () => {
    h = await behaviourHome({
      decisions: [
        talk('Welcome. May I have your name?'),
        talk('Sure. May I have your name?'),
        talk('What colour would you like instead?'),
        // The same question in nearly the same words.
        talk('And what colour would you like instead?'),
      ],
    });
    await h.arrive();
    expect(await h.say('Hello, I am here for the cover review.')).toEqual(['Welcome. May I have your name?']);

    // Spoken in fragments: nothing is answered, and no model is asked.
    expect(await h.say('About your name.')).toEqual([]);
    expect(await h.say("Um, sometimes there's an echo, but uh.")).toEqual([]);
    expect(h.modelRequests()).toHaveLength(1);

    // The next whole turn is answered, with the fragments before it; the name is not asked for again.
    expect(await h.say('Can we talk about the cover now?')).toEqual(['Sure.']);
    expect(partyWords(h).at(-1)).toBe(
      "About your name. Um, sometimes there's an echo, but uh. Can we talk about the cover now?",
    );
    expect(await h.say('The colours look off on page two.')).toEqual(['What colour would you like instead?']);
    expect(await h.say('Red, I think, for the title.')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(4);
  });

  it('hosting, it checks before a model end and goes on when somebody has something else (PANT-3307)', async () => {
    h = await behaviourHome({ settings: { 'meetings.stance': 'host' }, decisions: [GOODBYE, talk('I have that.')] });
    h.hosting();
    await h.arrive();
    expect((await h.say('That concludes the review.')).join(' ')).toContain(MEETING_CLOSING_LINE);
    await h.pass(CLOSING_QUIET_MS - 1_000);
    expect(await h.say('Wait, hold on. Please note the new deadline.')).toEqual(['I have that.']);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(h.link.leaveCalls).toHaveLength(0);
    await h.leave();
  });

  it('hosting, it ends the call for everybody after an unanswered check (PANT-3307)', async () => {
    h = await behaviourHome({ settings: { 'meetings.stance': 'host' }, decisions: [GOODBYE] });
    h.hosting();
    await h.arrive();
    await h.say('That concludes the review.');
    expect(h.link.leaveCalls).toHaveLength(0);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(await h.over()).toEqual(['ended', 'asked_to_end']);
    expect(h.link.leaveCalls.map(({ reason }) => reason)).toEqual(['asked_to_end']);
  });

  it('hears an unnamed hold on after an explicit group goodbye', async () => {
    h = await behaviourHome({ settings: { 'meetings.listen': 'addressed' } });
    await h.arrive();
    h.media().holdSpeech = true;
    await h.say('Please leave the meeting.');
    h.media().holdSpeech = false;
    expect(await h.say('Hold on.')).toEqual([MEETING_STILL_HERE_LINE]);
    expect(h.media().interrupts).toBe(1);
    await h.pass(6000);
    expect(h.link.leaveCalls).toHaveLength(0);
  });

  it('asked to leave, it goes after the quiet, and talk that is not "wait" keeps it only so long (PANT-3307)', async () => {
    h = await behaviourHome();
    await h.arrive();
    await h.say('Please leave the meeting.');
    expect(h.link.leaveCalls).toHaveLength(0);
    for (let i = 0; i < 6; i += 1) {
      await h.say('The proofs come back on Friday.');
      await h.pass(3_000);
    }
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
    expect(h.link.leaveCalls).toHaveLength(1);
  });

  it('stays when people say they are dropping off: no goodbye, no end', async () => {
    h = await behaviourHome({
      settings: { 'meetings.stance': 'meeting' },
      decisions: [
        talk('Hello, I am listening.'),
        GOODBYE,
        talk('Thanks, goodbye!'),
        talk('Noted: the proofs are late.'),
      ],
    });
    await h.arrive();
    await h.say('Hello, this is the cover review.');
    expect(await h.say("I think we're gonna drop.")).toEqual([]);
    expect(await h.say('We are wrapping up in a minute.')).toEqual([]);
    expect((await h.states())[0]).toEqual(['in_meeting', null]);
    expect(await h.live()).toBeDefined();
    expect(h.link.leaveCalls).toHaveLength(0);
    expect(await h.say('One more thing: the proofs are late.')).toEqual(['Noted: the proofs are late.']);
    expect(h.spoken().join(' ')).not.toMatch(/goodbye|thank you for calling/i);

    // It leaves when the operator says so.
    await h.leave();
    expect(await h.over()).toEqual(['ended', 'operator']);
  });

  it('screening a meeting, the model still cannot end it on "we are going to drop"', async () => {
    h = await behaviourHome({ settings: { 'meetings.stance': 'screen' }, decisions: [GOODBYE, talk('Of course.')] });
    await h.arrive();
    expect(await h.say("We're going to drop, I think.")).toEqual([]);
    expect((await h.states())[0]).toEqual(['in_meeting', null]);
    expect(await h.say('Actually, can you note that the proofs are late?')).toEqual(['Of course.']);
  });

  it('answers a request to record truthfully, from its setting (D51)', async () => {
    h = await behaviourHome({ decisions: [talk('Hello, I am listening.')] });
    await h.arrive();
    await h.say('Hello, this is the cover review.');
    const asked = h.modelRequests().length;
    expect(await h.say('Can you record our voices and listen to each of us?')).toEqual([
      meetingRecordingAnswer(NOTES_ONLY, NAMES.answersFor),
    ]);
    expect(await h.say('Are you recording this meeting?')).toEqual([
      meetingRecordingAnswer(NOTES_ONLY, NAMES.answersFor),
    ]);
    expect(h.modelRequests()).toHaveLength(asked);
    expect(meetingRecordingAnswer(NOTES_ONLY, NAMES.answersFor)).toContain('not recording audio');
  });

  it('with audio on, says so; once it was stopped, says that nothing is recorded', async () => {
    h = await behaviourHome({
      records: true,
      settings: { 'meetings.record_audio': 'true' },
      decisions: [talk('Hello, I am listening.'), talk('Understood.')],
    });
    await h.arrive();
    await h.say('Hello, this is the cover review.', 'Riley');
    expect(h.link.recordings.started).toHaveLength(1);
    expect(await h.say('Are you recording this meeting?', 'Riley')).toEqual([
      meetingRecordingAnswer({ notes: true, audio: true }, NAMES.answersFor),
    ]);
    const [told] = await h.say('Stop recording, please.', 'Riley');
    expect(told).toContain(STOP_ACKNOWLEDGEMENT);
    expect(await h.say('Can you record us again?', 'Riley')).toEqual([
      meetingRecordingAnswer({ notes: false, audio: false }, NAMES.answersFor),
    ]);
    expect(h.link.recordings.started).toHaveLength(1);
  });

  it('says once that it cannot hear anyone when nothing comes in while people are there', async () => {
    h = await behaviourHome({ decisions: [talk('Hello, I am listening.'), talk('Yes, I can hear you now.')] });
    await h.arrive();
    // Nobody heard yet: no notice, however long it is quiet.
    await h.pass(DEAF_NOTICE_MS + 5_000);
    expect(h.spoken()).toHaveLength(1);
    await h.say('Hello, this is the cover review.');
    const before = h.spoken().length;
    await h.pass(DEAF_NOTICE_MS - 5_000);
    expect(h.spoken()).toHaveLength(before);
    await h.pass(10_000);
    expect(h.spoken().slice(before)).toEqual([MEETING_DEAF_LINE]);
    // Once, until somebody is heard again.
    await h.pass(DEAF_NOTICE_MS);
    expect(h.spoken().slice(before)).toEqual([MEETING_DEAF_LINE]);
    expect(await h.say('Can you hear us now?')).toEqual(['Yes, I can hear you now.']);
    expect((await h.states())[0]).toEqual(['in_meeting', null]);

    // Alone in the meeting, there is nobody to tell.
    h.media().signal('alone');
    const quiet = h.spoken().length;
    await h.pass(DEAF_NOTICE_MS + 5_000);
    expect(h.spoken().slice(quiet)).not.toContain(MEETING_DEAF_LINE);
  });

  it('`meetings.deaf_notice_seconds` 0 never says it', async () => {
    h = await behaviourHome({
      settings: { 'meetings.deaf_notice_seconds': '0' },
      decisions: [talk('Hello, I am listening.')],
    });
    await h.arrive();
    await h.say('Hello, this is the cover review.');
    const before = h.spoken().length;
    await h.pass(3 * DEAF_NOTICE_MS);
    expect(h.spoken()).toHaveLength(before);
  });

  it('reads a name back once, takes the correction, and never asks for it again', async () => {
    h = await behaviourHome({
      decisions: [
        { say: 'Thank you. What would you like to cover?', action: null, facts: { name: 'Dana Exampel' } },
        { say: 'Thank you, Dana Example.', action: null, facts: { name: 'Dana Example' } },
        talk('May I have your name? What is on the agenda?'),
      ],
    });
    await h.arrive();
    expect(await h.say('Hi, this is Dana Exampel.')).toEqual([`Thank you. ${meetingNameReadBack('Dana Exampel')}`]);
    expect(await h.say("No, it's Dana Example.")).toEqual(['Thank you, Dana Example.']);
    expect(await h.say('We are here to review the cover.')).toEqual(['What is on the agenda?']);
    // The model is told that a name is recorded, never the name itself in a notice.
    const notices = (h.modelRequests().at(-1)?.input.context ?? []).filter(
      (part) => part.type === 'text' && part.origin === 'system_notice',
    );
    expect(JSON.stringify(notices)).toContain('A name is recorded');
    expect(JSON.stringify(notices)).not.toContain('Dana');
  });

  it('a confirmed name is never asked for again, in a screened meeting too', async () => {
    h = await behaviourHome({
      settings: { 'meetings.stance': 'screen' },
      decisions: [
        { say: 'Thank you.', action: null, facts: { name: 'Riley Sample' } },
        talk('Great. Which company are you with?'),
        talk('Who am I speaking with? And what is the call about?'),
      ],
    });
    await h.arrive();
    expect(await h.say('Hello, this is Riley Sample.')).toEqual([`Thank you. ${meetingNameReadBack('Riley Sample')}`]);
    expect(await h.say('Yes, that is right.')).toEqual(['Great. Which company are you with?']);
    expect(await h.say('Example Publishing, about a book cover.')).toEqual(['And what is the call about?']);
  });
});
