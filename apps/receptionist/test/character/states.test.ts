import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { characterCue } from '../../src/character/states.js';
import { createEventBus } from '../../src/events/bus.js';
import type { ConversationEvent } from '../../src/events/types.js';

function recording(name: string): ConversationEvent[] {
  return JSON.parse(readFileSync(new URL(`../fixtures/events/${name}.events.json`, import.meta.url), 'utf8'));
}
it('S9.30 maps recorded fit and no-fit calls in order', () => {
  const turns = Array(3).fill(['thinking', 'speaking']).flat();
  expect(recording('fit-forward').map(characterCue).filter(Boolean)).toEqual([
    'idle',
    'speaking',
    ...turns,
    'pleased',
    'pleased',
    'goodbye',
  ]);
  expect(recording('no-fit-message').map(characterCue).filter(Boolean)).toEqual([
    'idle',
    'speaking',
    'idle',
    ...turns,
    'sorry',
    'goodbye',
  ]);
});
it('S9.30 holds each expression over speech and closes the stream in sequence', () => {
  vi.useFakeTimers();
  try {
    const bus = createEventBus({ clock: { now: Date.now }, characterHoldMs: 500 });
    const seen: ConversationEvent[] = [];
    bus.subscribeAll((e) => seen.push(e));
    const ref = { scopeId: 'studio', sessionId: 'one', channel: { kind: 'live' as const, id: 'phone' } };
    bus.publish({
      ...ref,
      type: 'session.started',
      data: { contactId: 'guest', assurance: 'claimed', controls: [], mode: 'screen' },
    });
    bus.publish({ ...ref, type: 'runtime.signal', data: { signal: 'caller_speaking' } });
    bus.publish({ ...ref, type: 'turn.heard', data: { turn: 1, modality: 'audio' } });
    const states = () => seen.filter((e) => e.type === 'character.state').map((e) => e.data.state);
    for (const signal of ['ask_again', 'refused', 'booked'] as const) {
      bus.publish({ ...ref, type: 'conversation.signal', data: { signal } });
      bus.publish({ ...ref, type: 'reply.spoken', data: { turn: 1, by: 'model' } });
      vi.advanceTimersByTime(499);
      expect(states().at(-1)).not.toBe('speaking');
      vi.advanceTimersByTime(1);
    }
    bus.publish({
      ...ref,
      type: 'session.ended',
      data: { durationMs: 1500, turns: 1, endedBy: 'engine', outcome: 'ended' },
    });
    expect(states()).toEqual([
      'idle',
      'listening',
      'thinking',
      'confused',
      'speaking',
      'sorry',
      'speaking',
      'pleased',
      'speaking',
      'goodbye',
    ]);
    expect(seen.at(-1)?.type).toBe('session.ended');
    expect(seen.map((e) => e.seq)).toEqual(seen.map((_, i) => i + 1));
  } finally {
    vi.useRealTimers();
  }
});
