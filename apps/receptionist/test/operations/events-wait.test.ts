// UI.13: `calls.events` with `wait_ms` is a long poll: it resolves as soon as a newer event arrives,
// or with no events once the time passes. Timers are fake; the test moves them by hand.
import { describe, expect, it } from 'vitest';
import { callsEventsFollow, EVENTS_WAIT_MAX_MS } from '../../src/operations/ops/call-events.js';
import type { Slug } from '../../src/store/slug.js';
import { context, homeWith, invoke } from '../calls-store/fixtures.js';
import { beginCall, fakeTimers, liveSetup, withLiveCalls } from '../events-store/support.js';
import { SCENARIOS, type Scenario } from '../support/record-events.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as Scenario;

type Read = { source: string; ended: boolean; last_seq: number; events: { seq: number; type: string }[] };

/** Lets pending promise callbacks run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('calls.events long poll (UI.13)', () => {
  it('long poll resolves on event or timeout', async () => {
    const f = await homeWith(['studio']);
    const timers = fakeTimers();
    const live = liveSetup(timers);
    const ctx = { ...context(f), services: withLiveCalls(f, live) };
    const run = await beginCall(live, await f.stores.get(f.slugs.studio as Slug), noFit);
    const first = (await invoke(ctx, 'calls.events', { slug: 'studio', session_id: run.sessionId })) as Read;
    expect(first.events.map((e) => e.type)).toEqual(['session.started']);

    // Nothing newer yet: the read waits.
    let done: Read | undefined;
    const waiting = invoke(ctx, 'calls.events', {
      slug: 'studio',
      session_id: run.sessionId,
      after_seq: first.last_seq,
      wait_ms: 5_000,
    }).then((r) => {
      done = r as Read;
    });
    await settle();
    expect(done).toBeUndefined();
    expect(timers.size()).toBe(1);

    // A new event resolves it before the time passes.
    await run.turn();
    await waiting;
    expect(done?.events[0]?.seq).toBe(first.last_seq + 1);
    expect(done?.events.map((e) => e.type)).toContain('turn.heard');
    expect(timers.size()).toBe(0);

    // No new event: it resolves empty once the time passes, and not before.
    // The wait resolved on the first new event; the rest of the turn may have followed it.
    const caughtUp = (await invoke(ctx, 'calls.events', { slug: 'studio', session_id: run.sessionId })) as Read;
    const last = caughtUp.last_seq;
    expect(last).toBeGreaterThanOrEqual(done?.last_seq as number);
    let timedOut: Read | undefined;
    const idle = invoke(ctx, 'calls.events', {
      slug: 'studio',
      session_id: run.sessionId,
      after_seq: last,
      wait_ms: 5_000,
    }).then((r) => {
      timedOut = r as Read;
    });
    await settle();
    timers.advance(4_999);
    await settle();
    expect(timedOut).toBeUndefined();
    timers.advance(1);
    await idle;
    expect(timedOut).toMatchObject({ source: 'live', ended: false, last_seq: last, events: [] });

    // Events already there, an ended call or a finished record answer at once.
    const now = (await invoke(ctx, 'calls.events', {
      slug: 'studio',
      session_id: run.sessionId,
      wait_ms: EVENTS_WAIT_MAX_MS,
    })) as Read;
    expect(now.events.length).toBeGreaterThan(0);
    while (await run.turn());
    await run.finish();
    const ended = (await invoke(ctx, 'calls.events', {
      slug: 'studio',
      session_id: run.sessionId,
      after_seq: Number.MAX_SAFE_INTEGER - 1,
      wait_ms: EVENTS_WAIT_MAX_MS,
    })) as Read;
    expect(ended).toMatchObject({ ended: true, events: [] });
    expect(timers.size()).toBe(0);

    // The wait is capped.
    await expect(
      invoke(ctx, 'calls.events', { slug: 'studio', session_id: run.sessionId, wait_ms: EVENTS_WAIT_MAX_MS + 1 }),
    ).rejects.toThrow();
  });

  it('follow reads on after the last event and stops when the call has ended', () => {
    const input = { slug: 'studio', session_id: 'stub-1' };
    expect(callsEventsFollow.next(input, { ended: false, last_seq: 7, events: [] })).toEqual({
      ...input,
      after_seq: 7,
      wait_ms: EVENTS_WAIT_MAX_MS,
    });
    expect(callsEventsFollow.next(input, { ended: true, last_seq: 9, events: [{ seq: 9 }] })).toMatchObject({
      after_seq: 9,
    });
    expect(callsEventsFollow.next(input, { ended: true, last_seq: 9, events: [] })).toBeUndefined();
  });
});
