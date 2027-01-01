// PANT-3650, PANT-3886: the screens of a tab share one event stream over every receptionist, each hears only whom it
// asked for, and a refused stream is not asked for again every two seconds. A hidden tab holds no stream, except the one tab that keeps the alerts.
import { expect, it, vi } from 'vitest';
import { openEventStream, type StreamEvent } from '../../src/api/events';
import { createMemorySession } from '../../src/api/session';
import {
  type AlertsKeeper,
  leaseKeeper,
  lockKeeper,
  shareStreams,
  type TabVisibility,
} from '../../src/api/shared-stream';
import type { OpenStream } from '../../src/app/services';
import { createFakeStreamServer } from '../support/fake-stream';

const event = (seq: number, type: string, sessionId = 's-1', receptionist = 'desk'): StreamEvent => ({
  seq,
  receptionist,
  type,
  sessionId,
  at: '2026-12-27T16:00:00.000Z',
  data: {},
  untrusted: {},
});

function fakeTab() {
  let hidden = false;
  let keeper = false;
  const seen: (() => void)[] = [];
  const keeps: (() => void)[] = [];
  const wants: boolean[] = [];
  const visibility: TabVisibility = { hidden: () => hidden, onChange: (l) => void seen.push(l) };
  const alertsKeeper: AlertsKeeper = {
    want: (on) => void wants.push(on),
    isKeeper: () => keeper,
    onChange: (l) => void keeps.push(l),
  };
  return {
    visibility,
    keeper: alertsKeeper,
    wants,
    hide(on = true) {
      hidden = on;
      for (const l of seen) l();
    },
    keep(on = true) {
      keeper = on;
      for (const l of keeps) l();
    },
  };
}

function rig() {
  const tab = fakeTab();
  const opened: { options: Parameters<OpenStream>[0]; close: ReturnType<typeof vi.fn> }[] = [];
  const open = shareStreams(
    (options) => {
      const one = { options, close: vi.fn() };
      opened.push(one);
      return one;
    },
    { visibility: tab.visibility, keeper: tab.keeper },
  );
  const listen = (slug: string | undefined = 'desk', keepsAlerts = false) => {
    const seen: number[] = [];
    return { seen, handle: open({ slug, keepsAlerts, onEvent: (e) => seen.push(e.seq) }) };
  };
  const everybody = () => {
    const seen: string[] = [];
    return { seen, handle: open({ keepsAlerts: true, onEvent: (e) => seen.push(`${e.receptionist} ${e.seq}`) }) };
  };
  const live = (now: Record<string, string[]>) =>
    opened.at(-1)?.options.onLive?.(new Map(Object.entries(now).map(([who, ids]) => [who, new Set(ids)])));
  return { tab, opened, open, listen, everybody, live, send: (e: StreamEvent) => opened.at(-1)?.options.onEvent(e) };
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
});

it('one connection serves everybody, and a screen on one receptionist hears nobody else', async () => {
  const { opened, listen, everybody, send, live } = rig();
  const all = everybody();
  const desk = listen('desk');
  const sales = listen('sales');
  live({ desk: [], sales: [] });
  send(event(1, 'session.started', 's-1', 'desk'));
  send(event(1, 'session.started', 's-2', 'sales'));
  expect(opened).toHaveLength(1);
  expect(opened[0]?.options.slug).toBeUndefined();
  expect([all.seen, desk.seen, sales.seen]).toEqual([['desk 1', 'sales 1'], [1], [1]]);
  // One made just now is not carried yet: a new connection is, going on from where the old one stopped.
  listen('new-one');
  expect(opened).toHaveLength(2);
  expect(opened[0]?.close).toHaveBeenCalledTimes(1);
  expect(opened[1]?.options.position).toBe(opened[0]?.options.position);
  live({ desk: ['s-1'], sales: [], 'new-one': [] });
  listen('new-one');
  expect(opened).toHaveLength(2);
  // What is over is not told to a screen that opens later.
  const late = everybody();
  await tick();
  expect(late.seen).toEqual(['desk 1']);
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

it('closes the stream of a hidden tab and opens it again where it stopped when it is shown', async () => {
  const { tab, opened, listen, send } = rig();
  const calls = listen('desk');
  listen('sales');
  send(event(7, 'session.started', 's-9', 'sales'));
  tab.hide();
  expect(opened[0]?.close).toHaveBeenCalledTimes(1);
  tab.hide(false);
  expect(opened).toHaveLength(2);
  expect(opened[1]?.options.position).toBe(opened[0]?.options.position);
  send(event(8, 'turn.heard', 's-9', 'sales'));
  expect(calls.seen).toEqual([]);
  // A screen opened while the tab is hidden waits for it to be shown.
  tab.hide();
  listen('front');
  expect(opened).toHaveLength(2);
  tab.hide(false);
  expect(opened).toHaveLength(3);
});

it('stays open while hidden only in the tab that keeps the alerts', async () => {
  const { tab, opened, listen, everybody } = rig();
  const alerts = everybody();
  listen('sales');
  expect(tab.wants.at(-1)).toBe(true);
  tab.keep();
  tab.hide();
  expect(opened[0]?.close).not.toHaveBeenCalled();
  // Another tab took the alerts over: this hidden one lets them go.
  tab.keep(false);
  expect(opened[0]?.close).toHaveBeenCalledTimes(1);
  tab.keep();
  expect(opened).toHaveLength(2);
  alerts.handle.close();
  await tick();
  expect(tab.wants.at(-1)).toBe(false);
  expect(opened.at(-1)?.close).toHaveBeenCalledTimes(1);
});

it('lets one tab at a time hold the Web Lock for the alerts', async () => {
  // A lock manager shared by two tabs, as the browser's is.
  let holder: (() => void) | null = null;
  const waiting: { grant: () => void; signal?: AbortSignal }[] = [];
  const locks = {
    request(_name: string, options: { signal?: AbortSignal }, callback: () => Promise<void> | undefined) {
      return new Promise<void>((resolve, reject) => {
        const grant = () => {
          const done = callback() ?? Promise.resolve();
          holder = () => {};
          void done.then(() => {
            holder = null;
            resolve();
            const next = waiting.shift();
            next?.grant();
          });
        };
        options.signal?.addEventListener('abort', () => {
          const at = waiting.findIndex((one) => one.grant === grant);
          if (at >= 0) {
            waiting.splice(at, 1);
            reject(new DOMException('aborted', 'AbortError'));
          }
        });
        if (holder === null) grant();
        else waiting.push({ grant, signal: options.signal });
      });
    },
  } as unknown as LockManager;
  const first = lockKeeper(locks);
  const second = lockKeeper(locks);
  first.want(true);
  second.want(true);
  await tick();
  expect([first.isKeeper(), second.isKeeper()]).toEqual([true, false]);
  first.want(false);
  await tick();
  expect([first.isKeeper(), second.isKeeper()]).toEqual([false, true]);
});

it('passes the alerts by a lease where there are no Web Locks', () => {
  let now = 1000;
  const storage = window.localStorage;
  storage.clear();
  const first = leaseKeeper(storage, { id: 'a', now: () => now });
  const second = leaseKeeper(storage, { id: 'b', now: () => now });
  first.want(true);
  second.want(true);
  expect([first.isKeeper(), second.isKeeper()]).toEqual([true, false]);
  first.want(false);
  second.want(false);
  second.want(true);
  expect(second.isKeeper()).toBe(true);
  second.want(false);
  // A keeper tab that died stops renewing; its lease runs out and another tab takes it.
  storage.setItem('cardea:alerts-keeper', JSON.stringify({ id: 'gone', until: now + 5000 }));
  first.want(true);
  expect(first.isKeeper()).toBe(false);
  now += 6000;
  first.want(false);
  first.want(true);
  expect(first.isKeeper()).toBe(true);
  first.want(false);
});
