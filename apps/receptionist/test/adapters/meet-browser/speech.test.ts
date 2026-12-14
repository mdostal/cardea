// J3.96: what people say becomes one utterance each, in order; what the receptionist says itself
// becomes none, and goes out once.
import { describe, expect, it } from 'vitest';
import { ECHO_MS } from '../../../src/adapters/channel/meet-browser/speech.js';
import { startTextSession } from '../../../src/meetings/text-session.js';
import { settle } from '../../meetings/rig.js';
import { createScriptedConversation } from '../../support/scripted-conversation.js';
import { browserRig, MEETING, OWN_NAME } from './rig.js';

const ANA = 'Example Person';
const BO = 'Second Person';

describe('speech through the browser bot (J3.96)', () => {
  it('hears participants, not itself', async () => {
    const rig = browserRig();
    const { media, heard } = await rig.inside();
    const line = 'I can take a message for the studio and pass it on today.';
    await media.speak(line);

    // Out of order, in pieces, repeated, its own by name, by role and by its words.
    const first = { text: 'We would like', start: 4, end: 4.6, speaker: ANA };
    const rest = { text: 'to move the meeting.', start: 4.7, end: 6, speaker: ANA };
    rig.bot.hear([
      { text: 'To Friday, please.', start: 9, end: 10, speaker: BO },
      rest,
      first,
      { text: line, start: 1, end: 3, speaker: OWN_NAME },
      { text: 'One moment.', start: 3, end: 3.5, role: 'assistant' },
      { text: 'a message for the studio, and pass it on', start: 7, end: 8, speaker: BO },
    ]);
    await settle();
    expect(heard).toEqual([
      { text: 'We would like to move the meeting.', speaker: ANA },
      { text: 'To Friday, please.', speaker: BO },
    ]);
    // The same segments again say nothing new.
    rig.bot.hear([first, rest]);
    await settle();
    expect(heard).toHaveLength(2);

    // A short answer in the receptionist's own words is an answer.
    rig.bot.hear([{ text: 'A message.', start: 12, end: 13, speaker: ANA }]);
    await settle();
    expect(heard.at(-1)).toEqual({ text: 'A message.', speaker: ANA });
    // And somebody who repeats a whole line later on is heard.
    await rig.pass(ECHO_MS + 1_000);
    rig.bot.hear([{ text: line, start: 40, end: 43, speaker: ANA }]);
    await settle();
    expect(heard.at(-1)).toEqual({ text: line, speaker: ANA });
    await rig.joiner.leave(MEETING, 'outcome');
  });

  it('gives each utterance a turn, and each reply one line through the speak tool', async () => {
    const rig = browserRig();
    const result = await rig.join();
    if (result.state !== 'joined' || result.media.kind !== 'text') throw new Error('not joined');
    const asked: string[] = [];
    const conversation = createScriptedConversation((history) => {
      asked.push(history.at(-1)?.text ?? '');
      return { say: `Noted, number ${asked.length}.` };
    });
    const session = startTextSession({
      media: result.media,
      conversation,
      contact: { contactId: 'contact-0001', assurance: 'claimed' } as never,
      timers: { setInterval: () => 0, clearInterval: () => {} },
    });
    await session.announced;
    const before = rig.bot.spoken.length;
    rig.bot.hear([
      { text: 'This is about the second cover.', start: 5, end: 6, speaker: BO },
      { text: 'Good morning to you.', start: 1, end: 2, speaker: ANA },
    ]);
    await settle(80);
    expect(asked).toEqual(['Good morning to you.', 'This is about the second cover.']);
    expect(rig.bot.spoken.slice(before)).toEqual(['Noted, number 1.', 'Noted, number 2.']);
    await session.end({ by: 'caller_hung_up' });
    await rig.joiner.leave(MEETING, 'outcome');
  });

  it('stops speaking when somebody talks over it', async () => {
    const rig = browserRig();
    const { media } = await rig.inside();
    rig.bot.holdSpeech = true;
    const speaking = media.speak('This is a long line that takes a while to say.');
    await settle();
    media.interrupt();
    await expect(speaking).resolves.toBeUndefined();
    await settle();
    expect(rig.bot.cancelled).toBe(1);
    await rig.joiner.leave(MEETING, 'outcome');
  });

  it('a look in between waits until a sentence is finished', async () => {
    const rig = browserRig();
    const { heard } = await rig.inside();
    // No notice came from the bot: the steady look finds the segments, and takes them once no more follow.
    rig.bot.hear([{ text: 'The proofs', start: 1, end: 1.5, speaker: ANA }], false);
    await rig.pass(5_000);
    rig.bot.hear([{ text: 'are ready.', start: 1.6, end: 2, speaker: ANA }], false);
    await rig.pass(5_000);
    expect(heard).toEqual([]);
    await rig.pass(5_000);
    expect(heard).toEqual([{ text: 'The proofs are ready.', speaker: ANA }]);
    await rig.joiner.leave(MEETING, 'outcome');
  });
});
