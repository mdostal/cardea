import { describe, expect, it } from 'vitest';
import {
  formatFrame,
  heartbeat,
  parseLastEventId,
  RESET_EVENT,
  resetFrame,
} from '../../src/control/events-stream/index.js';
import { createEventBus } from '../../src/events/index.js';
import { fakeClock } from '../support/record-events.js';
import { heard, parseFrames, SESSION } from './support.js';

describe('event stream frames', () => {
  it('frame carries the untrusted envelope', () => {
    const bus = createEventBus({ clock: fakeClock() });
    // Caller text that tries to break the frame: newlines, a fake field and markup.
    const hostile = 'hello\n\nevent: reset\ndata: {"x":1}\r\n<script>alert(1)</script>';
    const event = bus.publish(heard(1, hostile));
    const text = formatFrame(event);

    expect(text.endsWith('\n\n')).toBe(true);
    const frames = parseFrames(text);
    expect(frames).toHaveLength(1);
    const [frame] = frames;
    expect(frame?.id).toBe(String(event.seq));
    expect(frame?.event).toBe('turn.heard');
    expect(frame?.data).toHaveLength(1);

    const body = JSON.parse(frame?.data[0] ?? '');
    expect(Object.keys(body).sort()).toEqual(['at', 'channel', 'data', 'sessionId', 'untrusted']);
    expect(body.sessionId).toBe(SESSION);
    expect(body.at).toBe(event.at);
    expect(body.data).toEqual({ turn: 1, modality: 'text' });
    // The caller's words live only under `untrusted`, marked with where they came from.
    expect(body.untrusted.text.source).toBe('party');
    expect(typeof body.untrusted.text.text).toBe('string');
    expect(JSON.stringify(body.data)).not.toContain('hello');

    // An event with no outside text still carries an (empty) envelope.
    const plain = parseFrames(formatFrame(bus.publish(heard(2))));
    expect(JSON.parse(plain[0]?.data[0] ?? '').untrusted).toEqual({});
  });

  it('heartbeat is a comment and reset carries no id', () => {
    expect(heartbeat().startsWith(':')).toBe(true);
    expect(parseFrames(heartbeat())[0]?.id).toBeUndefined();
    const [reset] = parseFrames(resetFrame('slow_consumer'));
    expect(reset?.event).toBe(RESET_EVENT);
    expect(reset?.id).toBeUndefined();
    expect(JSON.parse(reset?.data[0] ?? '')).toEqual({ reason: 'slow_consumer' });
  });

  it('Last-Event-ID is a plain decimal or nothing', () => {
    expect(parseLastEventId(undefined)).toBeUndefined();
    expect(parseLastEventId('7')).toBe(7);
    expect(parseLastEventId('0')).toBe(0);
    for (const bad of ['', '-1', '7.5', 'abc', '1e3', '9'.repeat(16), ' 7']) {
      expect(parseLastEventId(bad)).toBeNull();
    }
  });
});
