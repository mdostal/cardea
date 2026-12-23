// PANT-3265: captions cut "you sound pretty good, to be honest." in two. The second piece gets no reply of
// its own, but it stopped the reply to the first, so the meeting heard nothing.
import { expect, it } from 'vitest';
import { createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { startTextSession } from '../../src/meetings/text-session.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { scriptedTextMedia } from '../support/scripted-joiner.js';
import { meetingClock, settle } from './rig.js';

it.each([
  { said: 'to be honest.', interrupts: 0 },
  { said: 'Okay.', interrupts: 0 },
  { said: 'Stop.', interrupts: 1 },
  { said: 'Wait, wait.', interrupts: 1 },
  { said: 'How much does it cost?', interrupts: 1 },
])('"$said" over a reply interrupts it $interrupts times', async ({ said, interrupts }) => {
  const clock = meetingClock();
  const media = scriptedTextMedia();
  const behaviour = createMeetingBehaviour({
    clock,
    names: { receptionistName: 'Desk', answersFor: 'Studio' },
    listen: 'conversation',
  });
  const scripted = createScriptedConversation(() => ({ say: 'I am glad that helps.' }), 'scraps');
  const contact = { contactId: 'meeting:test-contact', assurance: 'claimed' as const };
  const conversation = await behaviour
    .wrap({ begin: async () => ({ ...scripted, openingLine: 'This is the AI desk.' }) })
    .begin({ channelSessionRef: 'fixture', contact });
  const session = startTextSession({
    media,
    conversation,
    contact,
    timers: clock,
    mayInterrupt: behaviour.mayInterrupt,
  });
  await session.announced;
  media.holdSpeech = true;
  media.hear('Fair enough, you sound pretty good.', 'Guest');
  await settle();
  expect(media.spoken.at(-1)).toBe('I am glad that helps.');
  media.hear(said, 'Guest');
  await settle();
  expect(media.interrupts).toBe(interrupts);
  media.release();
  await session.end({ by: 'caller_hung_up' });
});
