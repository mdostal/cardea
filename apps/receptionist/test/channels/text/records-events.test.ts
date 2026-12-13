// C4.14 (c4-channel-message-contract): a text session is recorded like a call, with its channel id and
// no recording; its events carry kind `message`; the operator's takeover reaches the thread and holds
// the model's replies back.
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_CHANNEL_ID, type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const MINUTE = 60_000;

describe('C4.14 records and events', () => {
  it('records, events and takeover', async () => {
    let n = 0;
    rig = await textRig({ answer: () => ({ say: `Reply ${++n}.`, action: null }) });
    const r = rig;

    // A finished session: one message, then the idle time.
    await r.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Hello, a short note.' });
    r.time.elapse(30 * MINUTE);
    await r.settle();
    const [finished] = await r.calls();
    expect(finished).toMatchObject({
      channel_id: TEXT_CHANNEL_ID,
      outcome: { kind: 'ended', why: 'caller_hung_up' },
    });
    // No recording: the transcript is the only thing kept.
    expect(finished?.recording_mode).toBe('transcript_only');
    const shown = await r.call('calls.show', { slug: r.slug, id: finished?.id });
    expect(shown.call).toMatchObject({ channel_id: TEXT_CHANNEL_ID, more_audio_recording_ids: [] });
    expect(shown.call.audio_recording_id).toBeNull();
    expect(r.recorderStarts).toEqual([]);

    // Every session event names the channel as kind `message`.
    const sessionEvents = r.events.filter((e) => 'channel' in e && e.channel !== undefined);
    expect(sessionEvents.length).toBeGreaterThan(0);
    for (const e of sessionEvents) expect((e as { channel: { kind: string } }).channel.kind).toBe('message');
    expect(r.ofType('session.started')[0]?.channel).toEqual({ id: TEXT_CHANNEL_ID, kind: 'message' });

    // A session in progress, taken over by the operator.
    await r.post({ thread: 'D-bravo', from: 'U-bravo', text: 'I need to speak to a person.' });
    const live = r.ofType('session.started')[1]?.sessionId as string;
    expect(r.texts('D-bravo')).toEqual(['Reply 2.']);
    await r.call('calls.live.take', { slug: r.slug, session_id: live }, true);
    await r.call('calls.live.say', { slug: r.slug, session_id: live, line: 'Hello, this is the operator.' });
    await r.settle();
    expect(r.texts('D-bravo')).toEqual(['Reply 2.', 'Hello, this is the operator.']);

    // While the operator holds it, a message from the other party gets no model reply.
    const asked = r.model.requests.length;
    await r.post({ thread: 'D-bravo', from: 'U-bravo', text: 'Thank you, here is my question.' });
    expect(r.model.requests).toHaveLength(asked);
    expect(r.texts('D-bravo')).toEqual(['Reply 2.', 'Hello, this is the operator.']);
    expect(r.texts('D-alpha')).toEqual(['Reply 1.']);
  });
});
