import { describe, expect, it } from 'vitest';
import {
  type ConversationEvent,
  createEventBus,
  type NewConversationEvent,
  withEvents,
} from '../../src/events/index.js';
import { CHANNEL, fakeClock, partyTurn, runTurn, SCOPE_ID } from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

const turnHeard = (scopeId: string, sessionId = 's-1'): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'turn.heard',
  data: { turn: 1, modality: 'text' },
});

async function oneTurn(withListeners: boolean) {
  const clock = fakeClock();
  const bus = createEventBus({ clock });
  const received: ConversationEvent[] = [];
  if (withListeners) {
    bus.subscribe({ scopeId: SCOPE_ID }, () => {
      throw new Error('listener failed');
    });
    bus.subscribe({ scopeId: SCOPE_ID }, () => new Promise(() => {}));
    bus.subscribe({ scopeId: SCOPE_ID }, async () => {
      throw new Error('async listener failed');
    });
    bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
      received.push(e);
    });
  }
  const host = withEvents(createStubHost({ replies: ['Hello, how can I help?'] }), bus, {
    scopeId: SCOPE_ID,
    channel: CHANNEL,
    clock,
  });
  const conversation = await host.begin({
    channelSessionRef: 'call-1',
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
  });
  const before = clock.now();
  const replies = await runTurn(conversation.handler, partyTurn(conversation.sessionId, 'hi'));
  return { replies, ticks: clock.now() - before, bus, received };
}

describe('event bus', () => {
  it('a throwing or slow listener cannot delay a turn', async () => {
    const bare = await oneTurn(false);
    const loaded = await oneTurn(true);
    expect(loaded.replies).toEqual(bare.replies);
    expect(loaded.ticks).toBe(bare.ticks);
    expect(loaded.received.map((e) => e.type)).toEqual(['session.started', 'turn.heard', 'reply.spoken']);

    // `publish` is synchronous: it returns the numbered event, not a promise.
    const result = loaded.bus.publish(turnHeard(SCOPE_ID, 'stub-1'));
    expect(result).not.toBeInstanceOf(Promise);
    expect(result.seq).toBe(4);
    await new Promise((resolve) => setImmediate(resolve));
    // One sync throw and one async rejection per event; the never-settling promise is simply not awaited.
    expect(loaded.bus.stats().listenerErrors).toBe(8);
    expect(loaded.bus.stats().published).toBe(4);
  });

  it('subscribers are scoped to one receptionist', () => {
    const bus = createEventBus({ clock: fakeClock() });
    const ofA: ConversationEvent[] = [];
    const ofB: ConversationEvent[] = [];
    const ofSession: ConversationEvent[] = [];
    bus.subscribe({ scopeId: 'rc-a' }, (e) => {
      ofA.push(e);
    });
    bus.subscribe({ scopeId: 'rc-b' }, (e) => {
      ofB.push(e);
    });
    const stop = bus.subscribe({ scopeId: 'rc-a', sessionId: 's-2' }, (e) => {
      ofSession.push(e);
    });
    bus.publish(turnHeard('rc-a'));
    bus.publish(turnHeard('rc-b'));
    bus.publish(turnHeard('rc-a', 's-2'));
    bus.publish(turnHeard('rc-b'));
    stop();
    bus.publish(turnHeard('rc-a', 's-2'));
    expect(ofA.every((e) => e.scopeId === 'rc-a')).toBe(true);
    expect(ofB.every((e) => e.scopeId === 'rc-b')).toBe(true);
    expect(ofA.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(ofB.map((e) => e.seq)).toEqual([1, 2]);
    expect(ofSession.map((e) => e.seq)).toEqual([2]);
  });

  it('rejects an event that breaks its schema and does not number it', () => {
    const bus = createEventBus({ clock: fakeClock() });
    const bad = { ...turnHeard('rc-a'), data: { turn: 1, modality: 'text', note: 'free text' } };
    expect(() => bus.publish(bad as unknown as NewConversationEvent)).toThrow(/invalid turn.heard/);
    const withText = {
      ...turnHeard('rc-a'),
      untrusted: { text: { text: 'x', source: 'assistant', truncated: false } },
    };
    expect(() => bus.publish(withText as unknown as NewConversationEvent)).toThrow();
    expect(bus.stats().rejected).toBe(2);
    expect(bus.publish(turnHeard('rc-a')).seq).toBe(1);
  });

  it('a scope id named like an emitter event is an ordinary scope', () => {
    const bus = createEventBus({ clock: fakeClock() });
    expect(() => bus.publish(turnHeard('error'))).not.toThrow();
  });

  it('publish p95 with three subscribers (metric events.publish_p95_ms)', () => {
    const bus = createEventBus({ clock: fakeClock() });
    for (let i = 0; i < 3; i++) bus.subscribe({ scopeId: SCOPE_ID }, () => {});
    const event = turnHeard(SCOPE_ID);
    const times: number[] = [];
    for (let i = 0; i < 10_000; i++) {
      const start = performance.now();
      bus.publish(event);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)] ?? Number.POSITIVE_INFINITY;
    console.info(`events.publish_p95_ms=${p95.toFixed(4)}`);
    expect(p95).toBeLessThan(1);
  });
});
