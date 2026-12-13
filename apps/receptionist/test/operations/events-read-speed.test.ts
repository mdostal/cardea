// The ui-event-store-ops metric: the median of 10 `calls.events` reads of a stored call with 500
// events. The target is 50 ms; this test prints the median and fails only well past it, so a slow
// machine does not make it flaky.
import { describe, expect, it } from 'vitest';
import type { Slug } from '../../src/store/slug.js';
import { context, homeWith, invoke } from '../calls-store/fixtures.js';
import { liveSetup, playCall, withLiveCalls } from '../events-store/support.js';
import { SCENARIOS, type Scenario } from '../support/record-events.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as Scenario;

describe('calls.events read speed (metric)', () => {
  it('reads 500 stored events quickly', async () => {
    const f = await homeWith(['studio']);
    const store = await f.stores.get(f.slugs.studio as Slug);
    const live = liveSetup();
    f.services = withLiveCalls(f, live);
    const run = await playCall(live, store, noFit);
    live.clock.advance(60_000);

    // Repeat the call's own events, with new seq numbers, up to 500.
    const played = (await store.get<{ n: number }>('select count(*) as n from call_events'))?.n ?? 0;
    expect(played).toBeGreaterThan(0);
    for (let copy = 1; copy * played < 500; copy++) {
      await store.run(
        `insert into call_events (call_id, seq, at, type, data_json, untrusted_json)
         select call_id, seq + ?, at, type, data_json, untrusted_json from call_events
         where call_id = ? and seq <= ? and seq + ? <= 500`,
        [copy * played, run.sessionId, played, copy * played],
      );
    }
    expect((await store.get<{ n: number }>('select count(*) as n from call_events'))?.n).toBe(500);

    const input = { slug: 'studio', call_id: run.sessionId, limit: 500 };
    const ctx = context(f);
    const warm = (await invoke(ctx, 'calls.events', input)) as { source: string; events: unknown[] };
    expect(warm.source).toBe('store');
    expect(warm.events).toHaveLength(500);
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      await invoke(ctx, 'calls.events', input);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const median = ((times[4] as number) + (times[5] as number)) / 2;
    console.log(`calls.events, 500 stored events: median of 10 reads ${median.toFixed(1)} ms`);
    expect(median).toBeLessThan(250);
  });
});
