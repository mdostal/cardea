// PANT-2889: a finished call's usage facts are kept with it and read back through `usage.list`, the
// same on every surface. Amounts only: no price, rate, cost or plan anywhere in the answer (D8).
import { describe, expect, it } from 'vitest';
import type { Slug } from '../../src/store/slug.js';
import { context, homeWith, invoke } from '../calls-store/fixtures.js';
import { SCENARIOS } from '../support/record-events.js';
import { liveSetup, playCall } from './support.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as (typeof SCENARIOS)[number];

describe('usage.list (PANT-2889)', () => {
  it('lists every finished call with the usage written in its end-of-call transaction', async () => {
    const f = await homeWith(['studio']);
    const store = await f.stores.get(f.slugs.studio as Slug);
    const live = liveSetup();
    const run = await playCall(live, store, noFit);

    const rows = await store.all<{ capability: string; amount: number }>(
      'select capability, amount from call_usage where call_id = ? order by capability',
      [run.sessionId],
    );
    expect(rows.map((r) => r.capability)).toEqual(['carrier', 'stt', 'tts']);

    const result = (await invoke(context(f, ['read']), 'usage.list', { slug: 'studio' })) as {
      calls: { call_id: string; items: { capability: string; adapter_id: string; unit: string; amount: number }[] }[];
    };
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]).toMatchObject({ call_id: run.sessionId, channel_id: expect.any(String), meeting_id: null });
    expect(result.calls[0]?.items).toEqual([
      { capability: 'carrier', adapter_id: 'phone-test', unit: 'ms', amount: 4500 },
      { capability: 'stt', adapter_id: 'fake-stt', unit: 'ms', amount: 4500 },
      // The characters of the scenario's spoken replies.
      { capability: 'tts', adapter_id: 'fake-tts', unit: 'chars', amount: 159 },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/price|cost|rate|plan|currency|billing/i);
  });

  it('deletes the usage with its call', async () => {
    const f = await homeWith(['studio']);
    const store = await f.stores.get(f.slugs.studio as Slug);
    const run = await playCall(liveSetup(), store, noFit);
    await store.transaction(async (tx) => {
      for (const table of ['call_events', 'call_turns', 'messages']) {
        await tx.run(`delete from ${table} where call_id = ?`, [run.sessionId]);
      }
      await tx.run('delete from calls where id = ?', [run.sessionId]);
    });
    expect((await store.get<{ n: number }>('select count(*) as n from call_usage'))?.n).toBe(0);
  });
});
