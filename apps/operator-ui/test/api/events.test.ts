import { waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createEventStore, openEventStream, type StreamEvent } from '../../src/api/events';
import { createMemorySession } from '../../src/api/session';
import { createFakeStreamServer } from '../support/fake-stream';
import { SAMPLE_EVENTS, SAMPLE_SLUG } from '../support/fixtures';

const bySeq = (seq: number): StreamEvent => {
  const event = SAMPLE_EVENTS.find((e) => e.seq === seq);
  if (!event) throw new Error(`no sample event ${seq}`);
  return event;
};

describe('UI.26 event stream and store', () => {
  it('ordered, deduplicated, resumed', async () => {
    // First connection: out of order, then every event again, then `reset`.
    // Second connection (the reconnect): an old event once more, then new ones.
    const server = createFakeStreamServer([
      {
        frames: [
          bySeq(43),
          bySeq(41),
          bySeq(42),
          { comment: 'heartbeat' },
          bySeq(41),
          bySeq(43),
          bySeq(42),
          { reset: true },
        ],
      },
      { frames: [bySeq(42), bySeq(45), bySeq(44)] },
    ]);
    const store = createEventStore();
    const onReset = vi.fn();
    const session = createMemorySession('tok_stream');
    const stream = openEventStream({
      slug: SAMPLE_SLUG,
      session: 's-0142',
      onEvent: store.add,
      onReset,
      auth: session,
      fetch: server.fetch,
    });

    await waitFor(() => expect(store.snapshot().map((e) => e.seq)).toEqual([41, 42, 43, 44, 45]));
    stream.close();

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(server.requests).toHaveLength(2);
    const [first, second] = server.requests;
    expect(first?.url).toBe('/api/v1/events/stream?slug=front-desk&session=s-0142');
    expect(first?.headers.authorization).toBe('Bearer tok_stream');
    expect(first?.headers['last-event-id']).toBeUndefined();
    expect(second?.headers['last-event-id']).toBe('43');
    expect(second?.headers.authorization).toBe('Bearer tok_stream');
    for (const request of server.requests) expect(request.url).not.toContain('tok_stream');

    // The stored events are the frames' content, untouched.
    expect(store.snapshot()[2]).toEqual(bySeq(43));
    expect(store.lastSeq()).toBe(45);
  });

  it('resumes from a given seq, and a 401 signs out without retrying', async () => {
    const server = createFakeStreamServer([{ frames: [], status: 401 }]);
    const session = createMemorySession('tok_stream');
    const onUnauthorized = vi.fn();
    openEventStream({
      slug: SAMPLE_SLUG,
      lastSeq: 40,
      onEvent: () => {},
      auth: session,
      onUnauthorized,
      fetch: server.fetch,
      retryMs: 1,
    });
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    expect(server.requests[0]?.headers['last-event-id']).toBe('40');
    expect(session.token()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.requests).toHaveLength(1);
  });

  it('a dropped connection reconnects after the last seq', async () => {
    const server = createFakeStreamServer([{ frames: [bySeq(41), bySeq(42)], close: true }, { frames: [bySeq(43)] }]);
    const store = createEventStore();
    const stream = openEventStream({
      slug: SAMPLE_SLUG,
      onEvent: store.add,
      auth: createMemorySession('tok_stream'),
      fetch: server.fetch,
      retryMs: 1,
    });
    await waitFor(() => expect(store.snapshot().map((e) => e.seq)).toEqual([41, 42, 43]));
    stream.close();
    expect(server.requests[1]?.headers['last-event-id']).toBe('42');
  });

  it('the store keeps one snapshot until something changes', () => {
    const store = createEventStore(3);
    const listener = vi.fn();
    store.subscribe(listener);
    store.add(bySeq(42));
    const snapshot = store.snapshot();
    store.add(bySeq(42));
    expect(store.snapshot()).toBe(snapshot);
    expect(listener).toHaveBeenCalledTimes(1);
    for (const seq of [41, 43, 44]) store.add(bySeq(seq));
    expect(store.snapshot().map((e) => e.seq)).toEqual([42, 43, 44]);
  });
});
