// PANT-2889: a finished call's usage facts are kept with it and read back through `usage.list`, the
// same on every surface. Amounts only: no price, rate, cost or plan anywhere in the answer (D8).
import { describe, expect, it } from 'vitest';
import type { Slug } from '../../src/store/slug.js';
import { callWithMessage, context, homeWith, invoke, seed } from '../calls-store/fixtures.js';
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
      next: string | null;
      calls: { call_id: string; items: { capability: string; adapter_id: string; unit: string; amount: number }[] }[];
    };
    expect(result.calls).toHaveLength(1);
    expect(result.next).toBeNull();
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

  // PANT-3635: a wrapper that bills by month reads every call since its last read, page by page.
  describe('reading further back', () => {
    type Page = { calls: { call_id: string; ended_at: string }[]; next: string | null };
    const read = (f: Awaited<ReturnType<typeof homeWith>>, input: Record<string, unknown>) =>
      invoke(context(f, ['read']), 'usage.list', { slug: 'studio', ...input }) as Promise<Page>;
    // Calls 1 to 7 end a second apart; call 8 ends at the same moment as call 7.
    const seeded = async () => {
      const f = await homeWith(['studio']);
      const calls = [1, 2, 3, 4, 5, 6, 7].map((n) => callWithMessage(n));
      calls.push(callWithMessage(8, { endedAt: calls[6]?.endedAt as string }));
      await seed(f, 'studio', calls);
      return f;
    };

    it('keeps only the calls that ended after ended_after, in any offset', async () => {
      const f = await seeded();
      const page = await read(f, { ended_after: '2026-12-01T10:00:04.000Z' });
      expect(page.calls.map((c) => c.call_id)).toEqual(['call-0008', 'call-0007', 'call-0006', 'call-0005']);
      expect(page.next).toBeNull();
      const offset = await read(f, { ended_after: '2026-12-01T11:00:04+01:00' });
      expect(offset.calls.map((c) => c.call_id)).toEqual(page.calls.map((c) => c.call_id));
    });

    it('pages with next until every call is read once, ties included', async () => {
      const f = await seeded();
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await read(f, {
          limit: 3,
          ended_after: '2026-12-01T10:00:01.000Z',
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...page.calls.map((c) => c.call_id));
        if (page.next === null) break;
        cursor = page.next;
      }
      expect(seen).toEqual(['call-0008', 'call-0007', 'call-0006', 'call-0005', 'call-0004', 'call-0003', 'call-0002']);
    });

    it('says next is null when the last page is exactly full', async () => {
      const f = await seeded();
      const first = await read(f, { limit: 4 });
      const second = await read(f, { limit: 4, cursor: first.next });
      expect(second.calls.map((c) => c.call_id)).toEqual(['call-0004', 'call-0003', 'call-0002', 'call-0001']);
      expect(second.next).toBeNull();
    });

    it('refuses a cursor it did not hand out, and a time that is not one', async () => {
      const f = await seeded();
      await expect(read(f, { cursor: 'not-a-cursor' })).rejects.toThrow(/cursor/);
      await expect(read(f, { ended_after: 'last tuesday' })).rejects.toThrow();
    });
  });
});
