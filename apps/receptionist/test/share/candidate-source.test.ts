// S23.16 (s23-candidates): readCandidates reads one receptionist's own database (the loop's versions, the live
// settings, the scored calls and the reviews scored by area) and gives what findCandidates gives for them. It
// writes nothing. Invented calls and wording only.
import { describe, expect, it } from 'vitest';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import { improveStore } from '../../src/settings/improve-store.js';
import { readCandidates } from '../../src/share/candidate-source.js';
import { HELD_CALLS_MIN } from '../../src/share/candidates.js';
import { type ReceptionistStore, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';

const NOTE = 'Keep each reply to one short sentence.';
const OTHER = 'Name the next step before asking anything.';

async function opened() {
  const h = await settingsHome();
  await h.add('other');
  const registry = await openSystemStore(h.home);
  const stores = new ReceptionistStores(h.home, registry);
  onCleanup(async () => {
    await stores.closeAll();
    await registry.close();
  });
  return { studio: await stores.get(slug('studio')), other: await stores.get(slug('other')) };
}

/** A finished call that started at `startedAt`, with a scorecard of `areas` when given. */
async function call(store: ReceptionistStore, id: string, startedAt: string, areas?: Record<string, number | null>) {
  await recordCall(store, {
    callId: id,
    contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
    outcome: { kind: 'ended', why: 'completed' },
    endedAt: startedAt,
    facts: {
      startedAt,
      channelId: 'channel.console',
      runtimeId: 'text',
      modelId: 'llm.scripted',
      rulesHash: 'a'.repeat(64),
      counters: { turns: 1 },
      recordingState: 'on',
      turns: [{ idx: 0, role: 'party', text: 'Is the studio open on Saturday?' }],
    },
  });
  if (areas === undefined) return;
  const result = {
    score: 70,
    areas: Object.entries(areas).map(([area, score]) => ({ area, weight: 10, score, measured: score, marks: [] })),
  };
  await store.run(
    "insert into call_scores (call_id, score, judge_model, judged_at, result) values (?, 70, 'llm.fake', ?, ?)",
    [id, startedAt, JSON.stringify(result)],
  );
}

/** Every row of every table, to show nothing changed. */
async function everything(store: ReceptionistStore): Promise<unknown> {
  const tables = await store.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
  );
  const out: Record<string, unknown> = {};
  for (const { name } of tables) out[name] = await store.all(`select * from "${name}"`);
  return out;
}

const later = (i: number) => new Date(Date.now() + 60_000 * (i + 1)).toISOString();

describe('S23.16 readCandidates', () => {
  it("gives the candidates of one receptionist's own database and writes nothing", async () => {
    const { studio, other } = await opened();
    await call(studio, 'call-0', '2026-01-01T10:00:00.000Z', { moving_on: 52 });
    // Kept by the loop, from a call still kept.
    const history = improveStore(studio, { actor: 'system', via: 'cli' }, 'call-0');
    await history.apply({ 'improve.style_notes': [NOTE] }, { area: 'moving_on', from: 52, to: 66 });
    // Kept by the loop, from a call that was since erased.
    await improveStore(studio, { actor: 'system', via: 'cli' }, 'call-gone').apply(
      { 'improve.question_order': ['purpose', 'budget'] },
      { area: 'answering', from: 40, to: 60 },
    );
    // Applied by hand: nothing kept.
    await improveStore(studio, { actor: 'operator', via: 'cli' }).apply({ 'persona.purpose': 'Take messages.' });

    for (let i = 0; i < HELD_CALLS_MIN; i += 1) {
      await call(studio, `call-${i + 1}`, later(i), { moving_on: 60 + i, answering: 70, manner: null });
    }
    // A later call whose score is gone (its words went) counts for nothing.
    await call(studio, 'call-unscored', later(9));
    const records = createCallRecordsAccess(studio);
    await records.reviewCall('call-1', {
      rating: 'good',
      note: OTHER,
      tags: [],
      areas: { manner: 30, moving_on: 90 },
      at: later(10),
    });
    await records.reviewCall('call-unscored', {
      rating: 'good',
      note: '',
      tags: [],
      areas: { ending: 10 },
      at: later(11),
    });
    // Another receptionist's change and calls are never read.
    await improveStore(other, { actor: 'system', via: 'cli' }).apply(
      { 'improve.style_notes': [OTHER] },
      { area: 'moving_on', from: 10, to: 90 },
    );

    const before = await everything(studio);
    const otherBefore = await everything(other);
    const result = await readCandidates(studio);
    expect(await everything(studio)).toEqual(before);
    expect(await everything(other)).toEqual(otherBefore);

    expect(result.candidates).toEqual([
      {
        kind: 'style_note',
        version: 'v1',
        area: 'moving_on',
        score_before: 52,
        score_after: 66,
        held_calls: HELD_CALLS_MIN,
        adversarial_passed: true,
        notes: [NOTE],
      },
      // The judge did not score manner on call-1 (null), so only moving_on is a correction.
      {
        kind: 'scoring_correction',
        call: 'call-1',
        area: 'moving_on',
        judge_score: 60,
        person_score: 90,
        direction: 'too_harsh',
      },
    ]);
    expect(result.dropped).toEqual([
      { version: 'v2', key: 'improve.question_order', why: 'call_erased' },
      { version: 'v3', key: 'persona.purpose', why: 'never_candidate_key' },
    ]);
    expect(JSON.stringify(result)).not.toContain(OTHER);
  });

  it('an install with no versions, scores or reviews has no candidates', async () => {
    const { studio } = await opened();
    expect(await readCandidates(studio)).toEqual({ candidates: [], dropped: [] });
  });
});
