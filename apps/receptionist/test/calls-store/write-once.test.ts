// S1.56: a call is written once, at call end, in ONE transaction: nothing reaches the store while
// the call is live, and a failure at the end leaves nothing half-written.
import { describe, expect, it } from 'vitest';
import {
  type CallFacts,
  createSqliteOutcomeSink,
  SqliteCallStore,
  SqliteMessageStore,
} from '../../src/calls/sqlite-store.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import type { Store } from '../../src/store/sqlite.js';
import { callWithMessage, facts, homeWith } from './fixtures.js';

interface Spy {
  store: ReceptionistStore;
  /** Every call that reached the store, top level or inside a transaction. */
  log: string[];
}

/** Wraps a store so every write and transaction is logged. */
function spy(real: ReceptionistStore): Spy {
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
  const store = Object.assign(wrap(real, 'top'), { receptionistId: real.receptionistId, slug: real.slug });
  return { store, log };
}

async function count(store: Store, table: string): Promise<number> {
  return (await store.get<{ n: number }>(`select count(*) as n from ${table}`))?.n ?? -1;
}

describe('calls are written once (S1.56)', () => {
  it('one transaction at call end', async () => {
    const f = await homeWith(['studio']);
    const real = await f.stores.get(f.slugs.studio as Slug);
    const { store, log } = spy(real);
    const call = callWithMessage(1);

    // The live call: the host gathers facts in memory; the sink is built but not used.
    const live: CallFacts = { ...facts(), turns: [] };
    const sink = createSqliteOutcomeSink(store, { facts: () => live, now: () => call.endedAt });
    for (const turn of facts().turns) (live.turns as unknown[]).push(turn);
    expect(log).toEqual([]);
    expect(await count(real, 'calls')).toBe(0);

    await sink.record({
      sessionId: call.callId,
      contactId: call.contactId,
      callerAssurance: 'claimed',
      outcome: call.outcome,
      ...(call.message ? { message: call.message } : {}),
      summary: call.summary as string,
      memory: 'remembered',
    });

    // Exactly one top-level transaction; every write is inside it.
    expect(log.filter((l) => l.startsWith('top'))).toEqual(['top transaction']);
    expect(log.filter((l) => l.startsWith('tx run'))).toEqual([
      'tx run insert into calls',
      'tx run insert into call_turns',
      'tx run insert into call_turns',
      'tx run insert into call_turns',
      'tx run insert into call_notes',
      'tx run insert into messages',
      'tx run insert into audit_log',
    ]);
    expect(await count(real, 'calls')).toBe(1);
    expect(await count(real, 'call_turns')).toBe(3);
    expect(await count(real, 'messages')).toBe(1);

    // The audit row carries ids and the outcome kind, never text.
    const audit = await real.all<Record<string, unknown>>(
      "select subject_id, outcome_kind, runtime_id, model_id from audit_log where kind = 'call_recorded'",
    );
    expect(audit).toEqual([
      { subject_id: call.callId, outcome_kind: 'message_taken', runtime_id: 'carrier-speech', model_id: 'test-model' },
    ]);
  });

  it('keeps how sure the channel was of the caller', async () => {
    const f = await homeWith(['studio']);
    const real = await f.stores.get(f.slugs.studio as Slug);
    const sink = createSqliteOutcomeSink(real, { facts: () => facts(), now: () => '2026-12-01T10:00:00.000Z' });
    const levels = ['claimed', 'carrier_attested', 'verified'] as const;
    for (const callerAssurance of levels) {
      await sink.record({
        sessionId: `call-${callerAssurance}`,
        contactId: 'contact-1',
        callerAssurance,
        outcome: { kind: 'ended', why: 'completed' },
      });
    }
    const rows = await real.all<{ id: string; caller_assurance: string }>('select id, caller_assurance from calls');
    expect(new Map(rows.map((row) => [row.id, row.caller_assurance]))).toEqual(
      new Map(levels.map((level) => [`call-${level}`, level])),
    );
  });

  it('a failure at call end leaves nothing half-written', async () => {
    const f = await homeWith(['studio']);
    const real = await f.stores.get(f.slugs.studio as Slug);
    const call = callWithMessage(2);
    // A message with the same id already exists, so the message insert fails last but one.
    await new SqliteMessageStore(real).save(call.message as never);
    const sink = createSqliteOutcomeSink(real, { facts: () => facts(), now: () => call.endedAt });
    await expect(
      sink.record({
        sessionId: call.callId,
        contactId: call.contactId,
        callerAssurance: 'claimed',
        outcome: call.outcome,
        message: call.message,
      }),
    ).rejects.toThrow();
    expect(await count(real, 'calls')).toBe(0);
    expect(await count(real, 'call_turns')).toBe(0);
    expect(await count(real, 'audit_log where kind = ' + "'call_recorded'")).toBe(0);
  });

  it('keeps no transcript when recording is off and stops it where recording stopped', async () => {
    const f = await homeWith(['studio']);
    const real = await f.stores.get(f.slugs.studio as Slug);
    const off = new SqliteCallStore(real, () => facts({ recordingState: 'off' }));
    await off.save({
      callId: 'call-off',
      contactId: 'contact-1',
      outcome: { kind: 'ended', why: 'completed' },
      endedAt: '2026-12-01T10:00:00.000Z',
    });
    const stopped = new SqliteCallStore(real, () => facts({ recordingState: 'stopped', transcriptStoppedAtTurn: 2 }));
    await stopped.save({
      callId: 'call-stop',
      contactId: 'contact-2',
      outcome: { kind: 'ended', why: 'completed' },
      endedAt: '2026-12-01T10:01:00.000Z',
    });
    const turns = await real.all<{ call_id: string; idx: number }>(
      'select call_id, idx from call_turns order by call_id, idx',
    );
    expect(turns).toEqual([
      { call_id: 'call-stop', idx: 0 },
      { call_id: 'call-stop', idx: 1 },
    ]);
    expect((await off.list()).map((c) => c.callId)).toEqual(['call-stop', 'call-off']);
  });
});
