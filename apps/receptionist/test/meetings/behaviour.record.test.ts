// J3.91: a meeting is one entry among the calls, with how it was reached, what came of it and why the
// receptionist left. What was said is outside text, and the way in is in none of it.
import { afterEach, describe, expect, it } from 'vitest';
import { OTHER_SLUG } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, messageTaken, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('the record of a meeting (J3.91)', () => {
  it('one record per meeting', async () => {
    // Screened as a call, so that the meeting ends in a message.
    h = await behaviourHome({
      settings: { 'meetings.stance': 'screen' },
      decisions: [talk('Thank you. What is it about?'), messageTaken()],
    });
    await h.arrive();
    await h.say('Hello, this is Riley.', 'Riley');
    await h.say('The proofs are ready MARKER-SAID.', 'Riley');
    expect(await h.over()).toEqual(['ended', 'outcome']);

    const list = (await h.service.call('calls.list', { slug: SLUG })).body;
    expect(list.data.calls).toHaveLength(1);
    const { call, data, untrusted, lines } = await h.record();
    expect(call).toMatchObject({
      path: 'meeting',
      channel_id: 'channel.test-meet',
      meeting_id: await h.meetingId(),
      leave_reason: 'outcome',
      outcome: { kind: 'message_taken' },
      recording_state: 'on',
      recording_mode: 'transcript_only',
      audio_recording_id: null,
    });
    expect(lines.map(({ role }) => role)).toEqual([
      'assistant',
      'party',
      'assistant',
      'party',
      'assistant',
      'assistant',
    ]);
    expect(JSON.stringify(data)).not.toContain('MARKER-SAID');
    expect(JSON.stringify(untrusted)).toContain('MARKER-SAID');
    for (const text of ['MARKER-LINK', 'zoom.us', 'pwd=']) {
      expect(JSON.stringify([list, data, untrusted])).not.toContain(text);
      expect(h.printed()).not.toContain(text);
    }
    // It belongs to one receptionist.
    expect((await h.service.call('calls.list', { slug: OTHER_SLUG })).body.data.calls).toEqual([]);
  });
});
