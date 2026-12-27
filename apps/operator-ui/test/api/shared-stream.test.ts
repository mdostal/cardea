// PANT-3650: the screens of a tab share one event stream per receptionist, and a refused stream is not asked for
// again every two seconds.
import { expect, it, vi } from 'vitest';
import { openEventStream, type StreamEvent } from '../../src/api/events';
import { createMemorySession } from '../../src/api/session';
import { shareStreams } from '../../src/api/shared-stream';
import type { OpenStream } from '../../src/app/services';
import { createFakeStreamServer } from '../support/fake-stream';

const event = (seq: number, type: string, sessionId = 's-1'): StreamEvent => ({
  seq,
  type,
  sessionId,
  at: '2026-12-27T16:00:00.000Z',
  data: {},
  untrusted: {},
});

function rig() {
  const opened: { options: Parameters<OpenStream>[0]; close: ReturnType<typeof vi.fn> }[] = [];
  const open = shareStreams((options) => {
    const one = { options, close: vi.fn() };
    opened.push(one);
    return one;
  });
  const listen = (slug = 'desk') => {
    const seen: number[] = [];
    return { seen, handle: open({ slug, onEvent: (e) => seen.push(e.seq) }) };
  };
  return { opened, open, listen, send: (e: StreamEvent) => opened[0]?.options.onEvent(e) };
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

it('opens one stream for every screen on a receptionist and closes it with the last', async () => {
  const { opened, listen, send } = rig();
  const alerts = listen();
  const calls = listen();
  send(event(1, 'session.started'));
  expect([alerts.seen, calls.seen]).toEqual([[1], [1]]);
  alerts.handle.close();
  // The next screen opens as the last one closes: the same stream goes on.
  calls.handle.close();
  const inbox = listen();
  await tick();
  expect(opened).toHaveLength(1);
  expect(opened[0]?.close).not.toHaveBeenCalled();
  inbox.handle.close();
  await tick();
  expect(opened[0]?.close).toHaveBeenCalledTimes(1);
  listen('sales');
  expect(opened[1]?.options.slug).toBe('sales');
});

it('gives a screen that opens during a call what the call already said, once and in order', async () => {
  const { listen, send } = rig();
  listen();
  send(event(1, 'session.started', 'over'));
  send(event(2, 'session.ended', 'over'));
  send(event(3, 'session.started'));
  send({ ...event(4, 'meeting.state', ''), meetingId: 'm-1' });
  const live = listen();
  send(event(5, 'turn.heard'));
  await tick();
  send(event(6, 'turn.heard'));
  expect(live.seen).toEqual([3, 5, 6]);
});

it('gives nothing more to a screen that closed, and does not share a stream of one conversation', async () => {
  const { opened, open, listen, send } = rig();
  listen();
  send(event(1, 'session.started'));
  const gone = listen();
  gone.handle.close();
  await tick();
  send(event(2, 'turn.heard'));
  expect(gone.seen).toEqual([]);
  open({ slug: 'desk', session: 's-1', onEvent: () => {} });
  expect(opened).toHaveLength(2);
});

it('asks a refusing server again more and more slowly', async () => {
  vi.useFakeTimers();
  try {
    const server = createFakeStreamServer(Array.from({ length: 20 }, () => ({ frames: [], status: 429 })));
    const stream = openEventStream({
      slug: 'desk',
      onEvent: () => {},
      auth: createMemorySession('tok_stream'),
      fetch: server.fetch,
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    stream.close();
    expect(server.requests.length).toBeGreaterThan(5);
    expect(server.requests.length).toBeLessThan(12);
  } finally {
    vi.useRealTimers();
  }
});
