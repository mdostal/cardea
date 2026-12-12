// ui.live_event_to_paint_ms: from an event arriving on the stream to its line being in the DOM,
// over 200 events, in this test harness (happy-dom, no real paint). The target is p95 under 100 ms;
// the value is printed for the PR. Wall-clock time in a suite that runs files in parallel workers
// measures contention as much as the panel (23 ms alone, over 300 ms under load on a laptop), so the
// target is enforced only when CARDEA_ENFORCE_METRICS=1, for a run of this file on its own.
import { act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { renderPanel } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';

const COUNT = 200;
const TARGET_MS = 100;
const ENFORCE = process.env.CARDEA_ENFORCE_METRICS === '1';

describe('live panel metric', () => {
  it('ui.live_event_to_paint_ms p95 over 200 events', () => {
    const [started, heard, spoken] = NO_FIT_MESSAGE.filter((event) =>
      ['session.started', 'turn.heard', 'reply.spoken'].includes(event.type),
    );
    if (!started || !heard || !spoken) throw new Error('fixture changed');
    const { services, container } = renderPanel();
    act(() => services.stream.push(started));

    const times: number[] = [];
    for (let i = 0; i < COUNT; i += 1) {
      const base = i % 2 === 0 ? heard : spoken;
      const event: StreamEvent = { ...base, seq: 1000 + i };
      const t0 = performance.now();
      act(() => services.stream.push(event));
      if (!container.querySelector(`[data-seq="${event.seq}"]`)) throw new Error(`line ${event.seq} not drawn`);
      times.push(performance.now() - t0);
    }
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
    console.info(`ui.live_event_to_paint_ms p95=${p95.toFixed(2)} n=${COUNT} target=${TARGET_MS}`);
    expect(times).toHaveLength(COUNT);
    if (ENFORCE) expect(p95).toBeLessThan(TARGET_MS);
  }, 30_000);
});
