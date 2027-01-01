// Story metric (PANT-3747): a page of `conversations.list` over 12 receptionists and 5,000 calls, target 300 ms. As in
// list-latency.test.ts the median is printed, and only CARDEA_METRIC_STRICT=1 enforces the target itself, so a busy
// machine does not turn it red.
import { describe, expect, it } from 'vitest';
import type { Slug } from '../../src/store/slug.js';
import { type Ask, asking, homeAcross, phoneCall } from './across.js';
import { seed } from './fixtures.js';

const DESKS = 12;
const CALLS = 5_000;

describe('conversations latency (metric)', () => {
  it('median over 10 pages with 12 receptionists and 5,000 calls', async () => {
    const names = Array.from({ length: DESKS }, (_, n) => `desk-${n}`);
    const f = await homeAcross(Object.fromEntries(names.map((name) => [name, 'Example Studio'])));
    const per = Math.ceil(CALLS / DESKS);
    for (const [d, name] of names.entries()) {
      // One call written in full, then copied: the rows are the same and the set-up is quick.
      await seed(f, name, [phoneCall({ id: 'c', minute: 1, contact: 'ct_0', from: '+14155550123', line: 'ln_a' })]);
      const store = await f.stores.get(f.slugs[name] as Slug);
      const columns = (await store.all<{ name: string }>(`select name from pragma_table_info('calls')`))
        .map((column) => column.name)
        .filter((column) => !['id', 'contact_id', 'ended_at'].includes(column))
        .join(', ');
      await store.run(
        `with recursive n(i) as (select 1 union all select i + 1 from n where i < ?)
         insert into calls (id, contact_id, ended_at, ${columns})
           select 'c-' || ? || '-' || i, 'ct_' || (i % 97), strftime('%Y-%m-%dT%H:%M:%fZ', '2026-12-02', '+' || (i * 13 + ?) || ' minutes'), ${columns}
             from calls, n where id = 'c'`,
        [per, d, d],
      );
    }
    const ask = asking(f);
    const median = async (operation: string, input: Record<string, unknown>) => {
      await ask(operation, input);
      const times: number[] = [];
      for (let run = 0; run < 10; run++) {
        const start = performance.now();
        await ask(operation, input);
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      return ((times[4] ?? 0) + (times[5] ?? 0)) / 2;
    };
    const first = (await ask('conversations.list', {})) as { counts: { all: number }; next: string };
    expect(first.counts.all).toBeGreaterThanOrEqual(CALLS);
    const limit = process.env.CARDEA_METRIC_STRICT === '1' ? 300 : 3_000;
    for (const [what, operation, input] of [
      ['a page', 'conversations.list', {}],
      ['the next page', 'conversations.list', { cursor: first.next }],
      ['a search', 'conversations.list', { search: '555 0123' }],
      ['people', 'conversations.people', {}],
    ] as const) {
      const ms = await median(operation, input);
      console.log(`conversations: ${what}, 12 receptionists, 5,000 calls: median ${ms.toFixed(1)} ms`);
      expect(ms, what).toBeLessThan(limit);
    }
  }, 120_000);
});
