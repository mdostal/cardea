import { describe, expect, it } from 'vitest';
import {
  type ConversationEvent,
  createEventBus,
  runtimeEventSink,
  withEvents,
  withForwardEvents,
  withRecordingEvents,
} from '../../src/events/index.js';
import {
  CHANNEL,
  FORWARD_TARGET,
  fakeClock,
  fakeLiveChannel,
  fakeRecording,
  SCOPE_ID,
} from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

async function setup() {
  const clock = fakeClock();
  const bus = createEventBus({ clock });
  const events: ConversationEvent[] = [];
  bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
    events.push(e);
  });
  const host = withEvents(createStubHost({ replies: [] }), bus, { scopeId: SCOPE_ID, channel: CHANNEL, clock });
  const conversation = await host.begin({
    channelSessionRef: 'call-1',
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
  });
  return { bus, events, sessionId: conversation.sessionId };
}

describe('channel, runtime and recording decorators', () => {
  it('forward and runtime events are mapped without numbers', async () => {
    const { bus, events, sessionId } = await setup();
    const ok = withForwardEvents(fakeLiveChannel(), bus);
    const failing = withForwardEvents(fakeLiveChannel({ fail: true }), bus);

    await expect(ok.forward(sessionId, FORWARD_TARGET, 'warm')).resolves.toEqual({
      targetId: FORWARD_TARGET.id,
      mode: 'warm',
      reached: 'yes',
    });
    await expect(failing.forward(sessionId, FORWARD_TARGET, 'cold')).rejects.toThrow(/refused/);

    const nexted: string[] = [];
    const sink = runtimeEventSink(bus, sessionId, (e) => nexted.push(e.type));
    sink({ type: 'first_audio', atMs: 350 });
    sink({ type: 'barge_in', heardText: 'wait, one more thing' });
    sink({ type: 'silence', ms: 4000 });

    const forwards = events.filter((e) => e.type.startsWith('forward.'));
    expect(forwards.map((e) => [e.type, e.data])).toEqual([
      ['forward.attempted', { targetId: 'front-desk', mode: 'warm', by: 'model' }],
      ['forward.result', { targetId: 'front-desk', mode: 'warm', reached: 'yes', failed: false }],
      ['forward.attempted', { targetId: 'front-desk', mode: 'cold', by: 'model' }],
      ['forward.result', { targetId: 'front-desk', mode: 'cold', reached: 'unknown', failed: true }],
    ]);

    const signals = events.filter((e) => e.type === 'runtime.signal');
    expect(signals.map((e) => e.data)).toEqual([
      { signal: 'first_audio', ms: 350 },
      { signal: 'barge_in' },
      { signal: 'silence', ms: 4000 },
    ]);
    expect(signals[1]?.untrusted).toEqual({
      heard: { text: 'wait, one more thing', source: 'party', truncated: false },
    });
    expect(nexted).toEqual(['first_audio', 'barge_in', 'silence']);

    const digits = FORWARD_TARGET.e164.replace(/\D/g, '');
    const json = JSON.stringify(events);
    expect(json).not.toContain(digits);
    expect(json).not.toContain(digits.slice(-7));
    // Everything else on the adapter passes through.
    expect(ok.traits.kind).toBe('live');
    expect(ok.forwarded).toHaveLength(1);
  });

  it('records a recording stop with its reason, and nothing when the stop fails', async () => {
    const { bus, events, sessionId } = await setup();
    const recording = fakeRecording();
    const control = withRecordingEvents(recording, bus);
    await control.stop(sessionId);
    await control.stop(sessionId, 'operator');
    const broken = withRecordingEvents(
      {
        stop: async () => {
          throw new Error('no recording');
        },
      },
      bus,
    );
    await expect(broken.stop(sessionId)).rejects.toThrow();
    expect(recording.stopped).toEqual([sessionId, sessionId]);
    expect(events.filter((e) => e.type === 'recording.state').map((e) => e.data)).toEqual([
      { from: 'recording', to: 'stopped', reason: 'caller_request' },
      { from: 'recording', to: 'stopped', reason: 'operator' },
    ]);
  });

  it('emits nothing for a session the bus never saw start', async () => {
    const { bus, events } = await setup();
    const before = events.length;
    await withForwardEvents(fakeLiveChannel(), bus).forward('unknown-session', FORWARD_TARGET, 'cold');
    runtimeEventSink(bus, 'unknown-session')({ type: 'silence', ms: 10 });
    expect(events).toHaveLength(before);
  });
});
