import { describe, expect, it } from 'vitest';
import { RESET_EVENT, STREAM_CAP_MESSAGE, STREAM_LIMITS } from '../../src/control/events-stream/index.js';
import {
  bearer,
  FULL_TOKEN,
  fixture,
  heard,
  memorySink,
  openStream,
  parseFrames,
  started,
  streamPath,
  streamServer,
} from './support.js';

describe('event stream limits', () => {
  it('slow consumer is reset', async () => {
    const f = fixture();
    const slow = memorySink();
    const fast = memorySink();
    f.streams.open({ tokenId: 'slow', scopeId: 'studio' }, slow);
    f.streams.open({ tokenId: 'fast', scopeId: 'studio' }, fast);
    f.bus.publish(started());
    await Promise.resolve();

    // The slow client stops reading: its socket buffer grows past the limit.
    slow.pending = STREAM_LIMITS.maxPendingBytes + 1;
    f.bus.publish(heard(1, 'are you there'));
    f.bus.publish(heard(2, 'still there'));

    const frames = parseFrames(slow.text());
    expect(frames.at(-1)?.event).toBe(RESET_EVENT);
    expect(JSON.parse(frames.at(-1)?.data[0] ?? '')).toEqual({ reason: 'slow_consumer' });
    expect(slow.closed).toBe(true);
    // It got the frame that tipped it over and nothing after the reset.
    expect(frames.filter((fr) => fr.event === 'turn.heard')).toHaveLength(1);

    // The fast consumer and publish are unaffected: publish is synchronous and never waits on a
    // consumer, so both frames are already queued for the fast one when it returns, with the slow
    // one never having drained a byte.
    expect(fast.closed).toBe(false);
    expect(parseFrames(fast.text()).filter((fr) => fr.event === 'turn.heard')).toHaveLength(2);
    expect(f.streams.count()).toBe(1);
    expect(f.listeners()).toBe(1);
  });

  it('per-token stream cap', async () => {
    const f = fixture();
    const { app, port } = await streamServer(f);
    const readers = [];
    for (let i = 0; i < STREAM_LIMITS.perToken; i++) {
      const reader = await openStream(port, streamPath(), bearer(FULL_TOKEN));
      expect(reader.response.statusCode).toBe(200);
      readers.push(reader);
    }

    const fifth = await app.inject({ method: 'GET', url: streamPath(), headers: bearer(FULL_TOKEN) });
    expect(fifth.statusCode).toBe(429);
    expect(fifth.json()).toEqual({ error: { code: 'rate_limited', message: STREAM_CAP_MESSAGE } });
    expect(fifth.headers['content-type']).not.toContain('text/event-stream');
    expect(f.streams.count()).toBe(STREAM_LIMITS.perToken);

    // Publish returns at once with four open streams (none of their clients has read yet).
    const published = f.bus.publish(started());
    expect(published.seq).toBe(1);
    for (const reader of readers) await reader.waitForFrames(1);

    // Closing one frees a slot.
    readers[0]?.close();
    await readers[0]?.ended;
    const deadline = Date.now() + 5_000;
    while (f.streams.count() >= STREAM_LIMITS.perToken && Date.now() < deadline) {
      await new Promise((r) => setImmediate(r));
    }
    const again = await openStream(port, streamPath(), bearer(FULL_TOKEN));
    expect(again.response.statusCode).toBe(200);
  });

  it('per-receptionist stream cap', () => {
    const f = fixture();
    for (let i = 0; i < STREAM_LIMITS.perReceptionist; i++) {
      expect(f.streams.open({ tokenId: `tok-${i}`, scopeId: 'studio' }, memorySink()).ok).toBe(true);
    }
    const over = f.streams.open({ tokenId: 'tok-extra', scopeId: 'studio' }, memorySink());
    expect(over).toEqual({ ok: false, status: 429, message: STREAM_CAP_MESSAGE });
    // Another receptionist has its own budget.
    expect(f.streams.open({ tokenId: 'tok-extra', scopeId: 'annex' }, memorySink()).ok).toBe(true);
  });
});
