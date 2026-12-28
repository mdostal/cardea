// UI.9: a call's events are written with the call, in its one end-of-call transaction. Nothing is
// written while the call is live, and a failed write at call end leaves no events behind.
import { describe, expect, it } from 'vitest';
import { SqliteMessageStore } from '../../src/calls/sqlite-store.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import type { Store } from '../../src/store/sqlite.js';
import { homeWith } from '../calls-store/fixtures.js';
import { MESSAGE_ID, SCENARIOS } from '../support/record-events.js';
import { beginCall, liveSetup } from './support.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as (typeof SCENARIOS)[number];

/** Wraps a store so every write and transaction is logged. */
function spy(real: ReceptionistStore): { store: ReceptionistStore; log: string[] } {
  const log: string[] = [];
  const wrap = (s: Store, where: string): Store => ({
    exec: (sql) => {
      log.push(`${where} exec`);
      return s.exec(sql);
    },
    get: (sql, params) => s.get(sql, params),
    all: (sql, params) => s.all(sql, params),
    run: (sql, params) => {
      log.push(`${where} run ${sql.trim().split(/\s+/).slice(0, 3).join(' ')}`);
      return s.run(sql, params);
    },
    transaction: (fn) => {
      log.push(`${where} transaction`);
      return s.transaction((tx) => fn(wrap(tx, 'tx')));
    },
    close: () => s.close(),
  });
  return { store: Object.assign(wrap(real, 'top'), { receptionistId: real.receptionistId, slug: real.slug }), log };
}

async function count(store: Store, sql: string): Promise<number> {
  return (await store.get<{ n: number }>(`select count(*) as n from ${sql}`))?.n ?? -1;
}

describe('events are stored with the call (UI.9)', () => {
  it('events join the end-of-call transaction', async () => {
    const f = await homeWith(['studio']);
    const real = await f.stores.get(f.slugs.studio as Slug);
    const { store, log } = spy(real);
    const live = liveSetup();
    const published: string[] = [];
    live.bus.subscribeAll((e) => {
      published.push(`${e.seq} ${e.type}`);
    });

    const run = await beginCall(live, store, noFit);
    while (await run.turn());
    // The call is live: events are in the journal, nothing is on disk.
    expect(published.length).toBeGreaterThan(3);
    expect(log).toEqual([]);
    expect(await count(real, 'call_events')).toBe(0);

    await run.finish();

    // One top-level transaction; the events are written inside it, before the audit row.
    expect(log.filter((l) => l.startsWith('top'))).toEqual(['top transaction']);
    const writes = log.filter((l) => l.startsWith('tx run'));
    const first = writes.indexOf('tx run insert into call_events');
    expect(writes.slice(0, 1)).toEqual(['tx run insert into calls']);
    expect(writes.indexOf('tx run insert into messages')).toBeLessThan(first);
    expect(writes.at(-1)).toBe('tx run insert into audit_log');
    expect(writes.filter((l) => l === 'tx run insert into call_events')).toHaveLength(published.length);

    // The call keeps how sure the channel was of its caller (PANT-2591).
    expect(await real.all('select caller_assurance from calls')).toEqual([{ caller_assurance: 'carrier_attested' }]);

    // Every event of the session, in order, including `message.taken` and `session.ended`.
    const rows = await real.all<{ call_id: string; seq: number; type: string }>(
      'select call_id, seq, type from call_events order by seq',
    );
    expect(rows.map((r) => `${r.seq} ${r.type}`)).toEqual(published);
    expect(new Set(rows.map((r) => r.call_id))).toEqual(new Set([run.sessionId]));
    expect(rows.map((r) => r.type)).toContain('message.taken');
    expect(rows.at(-1)?.type).toBe('session.ended');
  });

  it('a failed end-of-call write leaves no events', async () => {
    const f = await homeWith(['studio']);
    const real = await f.stores.get(f.slugs.studio as Slug);
    // A message with the same id already exists, so the call's message insert fails.
    await new SqliteMessageStore(real).save({
      id: MESSAGE_ID,
      contactId: 'ct_0123456789abcdef01234567',
      callerName: 'Existing Caller',
      callbackNumber: '555-0100',
      reason: 'earlier call',
      summary: 'An earlier message.',
      summaryProvenance: 'summary',
      createdAt: '2026-12-01T09:00:00.000Z',
    });
    const live = liveSetup();
    const run = await beginCall(live, real, noFit);
    while (await run.turn());
    await expect(run.finish()).rejects.toThrow();
    expect(await count(real, 'calls')).toBe(0);
    expect(await count(real, 'call_events')).toBe(0);
  });
});
