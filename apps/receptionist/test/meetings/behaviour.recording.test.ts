// J3.82: what is kept of a meeting. Notes are taken and announced; audio only when the operator turned it
// on for meetings, whatever they chose for calls, and then that is announced. Anybody in the meeting stops
// both with one phrase, for the rest of the meeting, and nobody starts them again.
import { afterEach, describe, expect, it } from 'vitest';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const STOP = 'Could you stop recording, please?';

describe('recording in a meeting (J3.82)', () => {
  it('recording is announced and anyone can stop it', async () => {
    // Calls are recorded by default here; the meeting has its own choice, which is off.
    h = await behaviourHome({ records: true, decisions: [talk('Thank you. What is it about?')] });
    await h.arrive();
    expect(h.spoken()[0]).toContain('I take notes.');
    expect(h.spoken()[0]).not.toMatch(/audio/i);
    await h.say('Hello, this is Riley.');
    await h.leave();
    expect(h.link.recordings.started).toEqual([]);
    expect((await h.record()).call).toMatchObject({ audio_recording_id: null, recording_state: 'on' });

    await h.set('meetings.record_audio', 'true');
    h.script([talk('Thank you. What is it about?'), talk('I see.'), talk('Of course, it is on again.')]);
    await h.inviteAgain({ uid: 'event-0002@example.com' });
    await h.arrive();
    expect(h.spoken()[0]).toContain('The audio of this meeting is being recorded, and I take notes.');
    expect(h.spoken()[0]).toContain('"stop recording"');
    // From the end of the opening on, before anybody has said a word (PANT-4250).
    expect(h.link.recordings.started).toEqual([await h.meetingId()]);
    await h.say('Hello, this is Riley.', 'Riley');
    expect(h.link.recordings.started).toHaveLength(1);

    const [told] = await h.say(STOP, 'Somebody else');
    expect(told).toContain(STOP_ACKNOWLEDGEMENT);
    expect(h.link.recordings.stopped).toEqual(['RE0001']);
    await h.say('Example Studio, please record again, I allow it.', 'Riley');
    expect(h.link.recordings.started).toHaveLength(1);

    // Nor can the operator, on any surface.
    const { session_id } = await h.live();
    const refused = await h.service.confirmed('calls.recording.start', { slug: SLUG, session_id });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/asked/);
    expect(h.link.recordings.started).toHaveLength(1);

    await h.leave();
    const { call, lines } = await h.record();
    expect(call).toMatchObject({ audio_recording_id: 'RE0001', recording_state: 'stopped' });
    expect(lines.at(-1)).toMatchObject({ role: 'party', text: STOP });
    const audits = await h.withStore((_meetings, store) =>
      store.all<{ reason: string }>("select reason from audit_log where kind = 'recording_state_changed'"),
    );
    expect(audits.map(({ reason }) => reason)).toEqual(['caller_request']);
  });

  it('a way in that cannot record says so by announcing notes only', async () => {
    h = await behaviourHome({ settings: { 'meetings.record_audio': 'true' } });
    await h.arrive();
    expect(h.spoken()[0]).toContain('I take notes.');
    expect(h.spoken()[0]).not.toMatch(/audio/i);
  });
});
