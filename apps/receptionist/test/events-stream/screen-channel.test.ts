// The call screen's one operator-only channel carries both kinds (PANT-3509 merge with s24-listening-gate):
// `screen.state` from the listening gate and `screen.note` from the operator's own notes go through
// `publishScreen`, come back typed, and reach the receptionist-wide stream; a session stream gets neither.
import { describe, expect, it } from 'vitest';
import { untrustedText } from '../../src/events/types.js';
import { bearer, FULL_TOKEN, fixture, openStream, SESSION, SLUG, streamPath, streamServer } from './support.js';

const MEETING = 'mtg_0123456789abcdef01234567';
const NOTE_ID = 'snt_0123456789abcdef01234567';

describe('the screen channel', () => {
  it('publishes screen.state and screen.note and the stream forwards both', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    const reader = await openStream(port, streamPath(), bearer(FULL_TOKEN));
    const session = await openStream(port, streamPath(SLUG, SESSION), bearer(FULL_TOKEN));

    const state = f.bus.publishScreen({
      scopeId: SLUG,
      meetingId: MEETING,
      type: 'screen.state',
      audience: 'operator_only',
      data: { step: 'points', state: 'stopped', reason: 'not_in_call' },
    });
    const note = f.bus.publishScreen({
      scopeId: SLUG,
      meetingId: MEETING,
      type: 'screen.note',
      audience: 'operator_only',
      data: { noteId: NOTE_ID, change: 'added', pinned: false },
      untrusted: { text: untrustedText('Ask about the budget', 'operator') },
    });
    expect(state.type).toBe('screen.state');
    expect(state.data.step).toBe('points');
    expect(note.type).toBe('screen.note');
    expect(note.data.noteId).toBe(NOTE_ID);
    expect(note.seq).toBe(state.seq + 1);

    const frames = await reader.waitForFrames(2);
    expect(frames.map((frame) => frame.event)).toEqual(['screen.state', 'screen.note']);
    const bodies = frames.map((frame) => JSON.parse(frame.data.join('\n')));
    expect(bodies[0].data).toMatchObject({ step: 'points', state: 'stopped', reason: 'not_in_call' });
    expect(bodies[1].data).toMatchObject({ noteId: NOTE_ID, change: 'added' });
    expect(session.frames().some((frame) => frame.event?.startsWith('screen.'))).toBe(false);
  });

  it('forwards a meeting state even when a listener publishes on the screen channel while it is fanned out', async () => {
    const f = fixture();
    // As the screen room does: it hears `sitting_in` before the stream does, and starts its steps at once.
    f.bus.subscribeMeetings({ scopeId: SLUG }, (event) => {
      if (event.data.state !== 'sitting_in') return;
      f.bus.publishScreen({
        scopeId: SLUG,
        meetingId: event.meetingId,
        type: 'screen.state',
        audience: 'operator_only',
        data: { step: 'points', state: 'running', via: 'sitting_in' },
      });
    });
    const { port } = await streamServer(f);
    const reader = await openStream(port, streamPath(), bearer(FULL_TOKEN));

    f.bus.publishMeeting({ scopeId: SLUG, meetingId: MEETING, type: 'meeting.state', data: { state: 'sitting_in' } });

    const frames = await reader.waitForFrames(2);
    // The screen state is heard first, with the higher seq; the meeting state under it is not dropped.
    expect(frames.map((frame) => [frame.event, Number(frame.id)])).toEqual([
      ['screen.state', 2],
      ['meeting.state', 1],
    ]);
  });

  it('refuses an event that fits neither kind', () => {
    const f = fixture();
    expect(() =>
      // A screen.state body on a screen.note: the types refuse it too, so it goes in untyped.
      f.bus.publishScreen({
        scopeId: SLUG,
        meetingId: MEETING,
        type: 'screen.note',
        audience: 'operator_only',
        data: { step: 'points', state: 'running' },
      } as never),
    ).toThrow('invalid screen.note event');
  });
});
