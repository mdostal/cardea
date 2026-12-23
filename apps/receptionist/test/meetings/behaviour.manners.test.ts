// PANT-3314: six faults of manner from a hosted meeting rehearsal, one scripted meeting each. A half-heard
// "Cool, I" got the introduction again; a slow model reply was answered with "Sorry, I did not catch that";
// a reason the caller gave was met with a question offering another one; "I have noted your details" came in
// most replies; the caller's goodbye got "I am leaving the call now"; and noise the captions wrote in another
// script was answered as if it named somebody. Placeholder names; the model is scripted.
import { afterEach, describe, expect, it } from 'vitest';
import { HOST_APOLOGY } from '../../src/channels/host.js';
import { CLOSING_QUIET_MS } from '../../src/meetings/behaviour/behaviour.js';
import {
  MEETING_CLOSING_LINE,
  MEETING_ENDING_LINE,
  MEETING_UNCLEAR_LINE,
  meetingGoodbyeLine,
  meetingLanguagesLine,
} from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('manners in a hosted meeting (PANT-3314)', () => {
  it('1. waits for a cut-off fragment and never introduces itself again', async () => {
    h = await behaviourHome({
      decisions: [talk('Hello! This is Example Studio, an AI assistant. How can I help you today? Thanks for that.')],
    });
    await h.arrive();
    expect(await h.say('Cool, I')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(0);
    const said = await h.say('want to talk about the book cover.');
    expect(said).toEqual(['Thanks for that.']);
    // The fragment went to the model with the rest of the sentence.
    expect(JSON.stringify(h.modelRequests()[0]?.input.context)).toContain('Cool, I');
  });

  it('1. a greeting is still answered with one', async () => {
    h = await behaviourHome({ decisions: [talk('Good morning.')] });
    await h.arrive();
    expect(await h.say('Good morning, everyone.')).toEqual(['Good morning.']);
  });

  it('2. a model that took too long is not told as mishearing', () => {
    expect(HOST_APOLOGY).not.toMatch(/catch|hear|heard|understand/i);
    expect(HOST_APOLOGY).toMatch(/too long/);
  });

  it('3. a question that offers a reason is not asked once the caller said theirs', async () => {
    h = await behaviourHome({
      decisions: [
        talk('That sounds good. Do you need help with software? What kind of work is it?'),
        talk('Thank you. Are you looking for design support?'),
      ],
    });
    await h.arrive();
    expect(await h.say('We hoped he would send us some work, we run a print shop.')).toEqual([
      'That sounds good. What kind of work is it?',
    ]);
    expect(await h.say('Mostly posters and flyers for local events.')).toEqual(['Thank you.']);
  });

  it('3. before anybody said what they want, the question is asked', async () => {
    h = await behaviourHome({ decisions: [talk('Nice to meet you. Do you need help with software?')] });
    await h.arrive();
    expect(await h.say('Hi there, nice to meet you all.')).toEqual([
      'Nice to meet you. Do you need help with software?',
    ]);
  });

  it('4. says that it noted something once per new fact', async () => {
    h = await behaviourHome({
      decisions: [
        { say: 'I have noted your details. What is it about?', action: null, facts: { topic: 'posters' } },
        talk('I have noted your details. When do you need them?'),
        { say: 'I have noted your details. Thank you.', action: null, facts: { topic: 'posters', when: 'Friday' } },
      ],
    });
    await h.arrive();
    expect(await h.say('We would like some posters, please.')).toEqual([
      'I have noted your details. What is it about?',
    ]);
    expect(await h.say('It is for a street fair in the spring.')).toEqual(['When do you need them?']);
    expect(await h.say('By Friday if you can.')).toEqual(['I have noted your details. Thank you.']);
  });

  it('5. answers a goodbye with a short thanks and goodbye, never a cold "I am leaving"', async () => {
    h = await behaviourHome({
      decisions: [talk('Happy to help. I am leaving the call now, unless there is something else.')],
    });
    await h.arrive();
    expect(await h.say('Could you pass the poster idea on?')).toEqual(['Happy to help.']);
    const asked = h.modelRequests().length;
    expect(await h.say('Okay, thanks so much. Bye.')).toEqual([meetingGoodbyeLine()]);
    expect(meetingGoodbyeLine()).toBe('Thank you for your time. Goodbye.');
    // The model is not asked, and the conversation does not end on it.
    expect(h.modelRequests()).toHaveLength(asked);
  });

  it('5. hosting, a goodbye after it said it ends the call ends it, with no second goodbye (PANT-3307)', async () => {
    h = await behaviourHome({
      settings: { 'meetings.stance': 'host' },
      decisions: [{ say: 'Thank you. Goodbye!', action: { type: 'end', reason: 'caller_request' } }],
    });
    h.hosting();
    await h.arrive();
    expect((await h.say('That concludes the review.')).join(' ')).toContain(MEETING_CLOSING_LINE);
    expect(await h.say('Okay, thanks so much. Bye.')).toEqual([MEETING_ENDING_LINE]);
    expect(await h.over()).toEqual(['ended', 'asked_to_end']);
    expect(h.spoken()).not.toContain(meetingGoodbyeLine());
  });

  it('5. asked to leave, a goodbye while it goes gets no answer of its own (PANT-3307)', async () => {
    h = await behaviourHome();
    await h.arrive();
    await h.say('Please leave the meeting.');
    expect(await h.say('Thanks, bye.')).toEqual([]);
    await h.pass(CLOSING_QUIET_MS + 2_000);
    expect(await h.over()).toEqual(['ended', 'asked_to_leave']);
  });

  it('6. noise written as another script is not answered; a second in a row is asked about once', async () => {
    h = await behaviourHome({ decisions: [talk('Of course, I will pass that on.')] });
    await h.arrive();
    expect(await h.say('Звук шум')).toEqual([]);
    expect(await h.say('噪音噪音')).toEqual([MEETING_UNCLEAR_LINE]);
    expect(await h.say('เสียง')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(0);
    // Somebody heard clearly is answered as before.
    expect(await h.say('Could you pass a note on to the studio?')).toEqual(['Of course, I will pass that on.']);
  });

  it('6. two sentences in the same other script are a person: told its languages and offered a message', async () => {
    h = await behaviourHome({ decisions: [talk('مرحبا، سأنقل رسالتك.')] });
    await h.arrive();
    expect(await h.say('مرحبا، أريد أن أتحدث مع الاستوديو من فضلك.')).toEqual([]);
    expect(await h.say('هل يمكنك أن تنقل رسالة إلى المصمم؟')).toEqual([
      meetingLanguagesLine(['English'], 'Example Studio'),
    ]);
    expect(h.modelRequests()).toHaveLength(0);
    // From then on that person is answered, not ignored.
    expect(await h.say('شكرا، اسمي سامي وأريد ملصقات.')).toEqual(['مرحبا، سأنقل رسالتك.']);
    expect(h.modelRequests()).toHaveLength(1);
  });
});
