// Story metric: the median latency of messages.list over 10 runs with 1,000 messages seeded
// (target 50 ms). The median is printed for the PR; the test fails only far above the target,
// so a busy machine does not turn it red. CARDEA_METRIC_STRICT=1 enforces the target itself.
import { describe, expect, it } from 'vitest';
import { callWithMessage, context, homeWith, invoke, seed } from './fixtures.js';

describe('messages.list latency (metric)', () => {
  it('median over 10 runs with 1,000 messages', async () => {
    const f = await homeWith(['studio']);
    await seed(
      f,
      'studio',
      Array.from({ length: 1000 }, (_, i) => callWithMessage(i + 1)),
    );
    const ctx = context(f);
    await invoke(ctx, 'messages.list', { slug: 'studio' });
    const times: number[] = [];
    for (let run = 0; run < 10; run++) {
      const start = performance.now();
      const out = (await invoke(ctx, 'messages.list', { slug: 'studio', limit: 500 })) as { messages: unknown[] };
      times.push(performance.now() - start);
      expect(out.messages).toHaveLength(500);
    }
    times.sort((a, b) => a - b);
    const median = ((times[4] ?? 0) + (times[5] ?? 0)) / 2;
    console.log(`messages.list median over 10 runs, 1,000 messages, limit 500: ${median.toFixed(1)} ms`);
    expect(median).toBeLessThan(process.env.CARDEA_METRIC_STRICT === '1' ? 50 : 500);
  }, 120_000);
});
