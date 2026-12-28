// J3.81: with `listen: addressed` the receptionist stays out of the way. A fixed matcher in code decides
// whether somebody speaks to it; nothing else reaches the model, and it answers once.
import { afterEach, describe, expect, it } from 'vitest';
import { isAddressed, namesReceptionist } from '../../src/meetings/behaviour/addressed.js';
import { meetingPurposeLine } from '../../src/meetings/behaviour/lines.js';
import { type BehaviourHome, behaviourHome, INVITED, talk } from './behaviour-rig.js';
import { MINUTE } from './store-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('listening only (J3.81)', () => {
  it('S10.06 ignores raw sound and side conversations during playback until addressed', async () => {
    const home = await behaviourHome({
      settings: { 'meetings.listen': 'addressed' },
      decisions: [talk('I can pass a message on.'), talk('I will wait.')],
    });
    h = home;
    let barge!: () => boolean;
    const join = home.link.join.bind(home.link);
    home.link.join = async (request) => {
      const result = await join(request);
      if (result.state === 'joined' && result.media.kind === 'text') {
        result.media.listen = (allowed) => {
          barge = allowed;
        };
      }
      return result;
    };
    await home.arrive();
    const media = home.media();
    media.holdSpeech = true;
    expect(await home.say('Example Studio, can you help?', 'Guest A')).toEqual(['I can pass a message on.']);
    expect(barge()).toBe(false);
    media.hear('The proofs are ready.', 'Guest B');
    expect(media.interrupts).toBe(0);
    media.holdSpeech = false;
    expect(await home.say('Example Studio, please wait.', 'Guest A')).toEqual(['I will wait.']);
    expect(media.interrupts).toBe(1);
    expect(home.modelRequests()).toHaveLength(2);
    await home.leave();
  });

  it('speaks only when addressed', async () => {
    h = await behaviourHome({
      settings: { 'meetings.listen': 'addressed' },
      decisions: [
        talk('I can pass a message on. Who is it from?'),
        talk('Thank you, I have that.'),
        talk('It was Riley Sample.'),
      ],
    });
    await h.arrive();
    expect(h.spoken()[0]).toContain(meetingPurposeLine(INVITED, false));
    expect(h.spoken()[0]).not.toContain('Who is here');

    for (const line of [
      'Good morning, everyone.',
      'Did you see the proofs?',
      'Yes, what did the studio say about them?',
      'I will ask my assistant to send them again.',
      'An example of that would be good.',
    ]) {
      expect(await h.say(line, 'Riley'), line).toEqual([]);
      await h.pass(MINUTE / 2);
    }
    expect(h.modelRequests()).toHaveLength(0);

    // Its name, then the answer to its question, then nothing that is not for it.
    expect(await h.say('Example Studio, can you take something down for us?', 'Riley')).toEqual([
      'I can pass a message on. Who is it from?',
    ]);
    expect(await h.say('From Riley Sample.', 'Riley')).toEqual(['Thank you, I have that.']);
    expect(await h.say('So, back to the cover.', 'Riley')).toEqual([]);
    expect(await h.say('Who did I say it was from?', 'Riley')).toEqual(['It was Riley Sample.']);
    expect(h.modelRequests()).toHaveLength(3);

    // Later a question is for somebody else again. Everything that was said is in the notes.
    await h.pass(MINUTE);
    expect(await h.say('Can we meet again on Friday?', 'Riley')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(3);
    await h.leave();
    const { lines } = await h.record();
    expect(lines.filter(({ role }) => role === 'party')).toHaveLength(10);
  });

  it('knows its name from words that only look like it', () => {
    for (const said of [
      'Robin Desk, are you there?',
      'Hey Robin, what is next',
      'Robin, one question.',
      'Let us ask robin desk about it',
      'Is the AI assistant still here?',
      'Okay assistant, go on',
    ]) {
      expect(namesReceptionist(said, 'Robin Desk'), said).toBe(true);
    }
    for (const said of ['I saw a robin in the garden', 'My assistant will call', 'Put it on the desk', '']) {
      expect(namesReceptionist(said, 'Robin Desk'), said).toBe(false);
    }
    // A name that begins with an ordinary word needs all of it.
    expect(namesReceptionist('Front, please', 'Front Desk')).toBe(false);
    expect(namesReceptionist('Front desk, please', 'Front Desk')).toBe(true);

    const asked = { said: 'Which company is that?', until: 1000 };
    const told = { said: 'I have noted that.', until: 1000 };
    expect(isAddressed('Example Publishing.', 'Robin Desk', asked, 900)).toBe(true);
    expect(isAddressed('Example Publishing.', 'Robin Desk', asked, 1001)).toBe(false);
    expect(isAddressed('Let us move on.', 'Robin Desk', told, 900)).toBe(false);
    expect(isAddressed('Can you repeat that', 'Robin Desk', told, 900)).toBe(true);
    expect(isAddressed('Can you repeat that', 'Robin Desk', undefined, 900)).toBe(false);
  });
});
