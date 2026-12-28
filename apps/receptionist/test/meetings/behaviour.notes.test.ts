// PANT-3660: just take notes. The assistant says who it is and that it takes notes, and nothing else unless
// it is spoken to by name; "stop recording" stops the notes as in any meeting.
import { afterEach, describe, expect, it } from 'vitest';
import { meetingPurposeLine } from '../../src/meetings/behaviour/lines.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { type BehaviourHome, behaviourHome, NAMES, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('just take notes (PANT-3660)', () => {
  it('has no purpose to say', () => {
    expect(meetingPurposeLine(NAMES, true, 'notes')).toBe('');
  });

  it('announces itself and its notes, and answers only its name', async () => {
    h = await behaviourHome({
      settings: { 'meetings.stance': 'notes' },
      decisions: [talk('Yes, I am taking notes.')],
    });
    await h.arrive();
    const [opening] = h.spoken();
    expect(opening).toContain('Example Studio');
    expect(opening).toContain('I take notes.');
    expect(opening).toContain('"stop recording"');
    expect(opening).not.toMatch(/help/i);

    expect(await h.say('Hello everyone, shall we start?', 'Riley')).toEqual([]);
    expect(await h.say('The proofs come back on Friday.', 'Sam')).toEqual([]);
    expect(h.modelRequests()).toHaveLength(0);

    expect(await h.say('Example Studio, are you taking notes?', 'Riley')).toEqual(['Yes, I am taking notes.']);
  });

  it('stops the notes when asked', async () => {
    h = await behaviourHome({ settings: { 'meetings.stance': 'notes' } });
    await h.arrive();
    const [told] = await h.say('Could you stop recording, please?', 'Sam');
    expect(told).toContain(STOP_ACKNOWLEDGEMENT);
    await h.leave();
    expect((await h.record()).call).toMatchObject({ recording_state: 'stopped' });
  });
});
