// J3.127 — one loop for every text joiner.
// Given the shared text session with a scripted media, When participants speak, interrupt, fall
// silent and the operator takes the conversation over, Then utterances become turns in order,
// speech in progress is interrupted, the silence tick runs, a taken-over line is spoken through
// the same media, and closing the media ends the conversation once.
import { describe, expect, it } from 'vitest';
import { MEETING_TEXT_RUNTIME_ID, startTextSession, TEXT_SESSION_TICK_MS } from '../../src/meetings/text-session.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { scriptedTextMedia } from '../support/scripted-joiner.js';
import { meetingClock, settle } from './rig.js';

describe('shared text session (J3.127)', () => {
  it('one loop for every text joiner', async () => {
    const clock = meetingClock();
    const media = scriptedTextMedia();
    const contact = { contactId: 'meeting:test-contact', assurance: 'claimed' as const };
    let tickCount = 0;
    let finishCount = 0;

    const base = createScriptedConversation((history) => {
      const last = history.at(-1);
      return { say: `Reply to: ${last?.text ?? ''}` };
    }, 'meeting-conv-text-1');
    const conversation = {
      ...base,
      openingLine: 'Hello, AI assistant here.',
      tick() {
        tickCount += 1;
        return base.tick();
      },
      async finish(how: Parameters<typeof base.finish>[0]) {
        finishCount += 1;
        return base.finish(how);
      },
    };

    const speakers: string[] = [];
    const session = startTextSession({
      media,
      conversation,
      contact,
      timers: clock,
      onSpeech: (_, who) => speakers.push(who),
    });
    expect(session.runtimeId).toBe(MEETING_TEXT_RUNTIME_ID);
    await session.announced;
    expect(media.spoken).toEqual(['Hello, AI assistant here.']);

    // Utterances become turns in order.
    media.hear('First utterance', 'Speaker A');
    media.hear('Second utterance', 'Speaker B');
    await settle();
    expect(media.spoken).toEqual([
      'Hello, AI assistant here.',
      'Reply to: First utterance',
      'Reply to: Second utterance',
    ]);

    expect(speakers).toEqual(['agent', 'none', 'caller', 'caller', 'agent', 'agent', 'none']);
    // Speech in progress is interrupted when a participant speaks.
    media.holdSpeech = true;
    media.hear('Trigger long speech');
    await settle();
    expect(media.spoken.at(-1)).toBe('Reply to: Trigger long speech');
    expect(media.interrupts).toBe(0);

    media.holdSpeech = false;
    media.hear('Interrupting now');
    await settle();
    expect(media.interrupts).toBe(1);
    expect(media.spoken.at(-1)).toBe('Reply to: Interrupting now');

    // The silence tick runs on the injected clock.
    const ticksBefore = tickCount;
    clock.elapse(TEXT_SESSION_TICK_MS * 3);
    expect(tickCount).toBe(ticksBefore + 3);

    // Operator takeover speaks through the same media.
    await session.output.speak(conversation.sessionId, 'Operator stepping in.');
    expect(media.spoken.at(-1)).toBe('Operator stepping in.');

    // Closing the media ends the conversation once.
    await media.close();
    await media.close();
    const outcome = await session.done;
    expect(outcome).toBeDefined();
    expect(finishCount).toBe(1);
  });

  it('an opening line that could not be said announces nothing (PANT-4250)', async () => {
    const media = scriptedTextMedia();
    media.speak = async () => {
      throw new Error('the voice is down');
    };
    const base = createScriptedConversation(() => ({ say: 'Hello.' }), 'meeting-conv-text-2');
    const session = startTextSession({
      media,
      conversation: { ...base, openingLine: 'The audio of this meeting is being recorded.' },
      contact: { contactId: 'meeting:test-contact', assurance: 'claimed' },
      timers: meetingClock(),
    });
    let announced = false;
    void session.announced.then(() => {
      announced = true;
    });
    await session.done.catch(() => undefined);
    await settle();
    expect(announced).toBe(false);
  });
});
