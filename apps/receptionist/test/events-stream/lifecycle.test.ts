import { describe, expect, it } from 'vitest';
import type { StreamClock } from '../../src/control/events-stream/index.js';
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
  until,
} from './support.js';

/** A clock whose intervals fire only when the test moves it. */
function manualClock() {
  let now = 0;
  const timers = new Map<number, { fn: () => void; ms: number; next: number }>();
  let id = 0;
  const clock: StreamClock & { advance(ms: number): void; active(): number } = {
    setInterval(fn, ms) {
      id++;
      timers.set(id, { fn, ms, next: now + ms });
      return id;
    },
    clearInterval(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.values()].filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
        if (due === undefined) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
      }
      now = end;
    },
    active: () => timers.size,
  };
  return clock;
}

describe('event stream lifecycle', () => {
  it('heartbeat and cleanup on disconnect', async () => {
    const clock = manualClock();
    const f = fixture({ clock });
    const { port } = await streamServer(f);
    const reader = await openStream(port, streamPath(), bearer(FULL_TOKEN));
    expect(f.listeners()).toBe(1);

    clock.advance(14_999);
    clock.advance(1);
    await until(() => reader.frames().some((fr) => fr.comment === 'heartbeat'), 'a heartbeat');
    expect(reader.frames().filter((fr) => fr.comment === 'heartbeat')).toHaveLength(1);

    reader.close();
    await until(() => f.streams.count() === 0, 'the stream to close');
    expect(f.listeners()).toBe(0);
    expect(clock.active()).toBe(0);
    // Publishing after the disconnect reaches nobody and does not throw.
    expect(() => f.bus.publish(started())).not.toThrow();
    expect(f.bus.stats().listenerErrors).toBe(0);
  });

  it('a heartbeat is sent every 15 seconds and not before', () => {
    const clock = manualClock();
    const f = fixture({ clock });
    const sink = memorySink();
    const opened = f.streams.open({ tokenId: 't', scopeId: 'studio' }, sink);
    expect(opened.ok).toBe(true);
    clock.advance(14_999);
    expect(sink.text()).toBe('');
    clock.advance(1);
    clock.advance(15_000);
    expect(parseFrames(sink.text()).filter((fr) => fr.comment === 'heartbeat')).toHaveLength(2);
  });

  it('dispose closes every stream and refuses new ones', async () => {
    const clock = manualClock();
    const f = fixture({ clock });
    const sinks = [memorySink(), memorySink()];
    for (const sink of sinks) f.streams.open({ tokenId: 't', scopeId: 'studio' }, sink);
    expect(f.listeners()).toBe(2);
    f.streams.dispose();
    expect(sinks.every((s) => s.closed)).toBe(true);
    expect(f.listeners()).toBe(0);
    expect(clock.active()).toBe(0);
    expect(f.streams.open({ tokenId: 't', scopeId: 'studio' }, memorySink()).ok).toBe(false);
    f.bus.publish(heard(1));
    expect(sinks.every((s) => !s.text().includes('turn.heard'))).toBe(true);
  });

  it('closing the server ends open streams instead of hanging', async () => {
    const f = fixture();
    const { app, port } = await streamServer(f);
    const reader = await openStream(port, streamPath(), bearer(FULL_TOKEN));
    await app.close();
    await reader.ended;
    expect(f.listeners()).toBe(0);
  });
});
