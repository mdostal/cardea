// S23.27 (s23-restate): prepareLessons restates one receptionist's candidates against the install's own index and
// the receptionist's budget, and writes nothing. Invented calls and wording only.
import { describe, expect, it } from 'vitest';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import { improveStore } from '../../src/settings/improve-store.js';
import { HELD_CALLS_MIN } from '../../src/share/candidates.js';
import { prepareLessons } from '../../src/share/prepare.js';
import type { RestateRequest, Restater } from '../../src/share/restate.js';
import { type ReceptionistStore, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';

const NOTE = 'Keep each reply to one short sentence about the gutter survey.';
const GENERAL = 'Give the next step in one short line.';

async function call(store: ReceptionistStore, id: string, startedAt: string, areas: Record<string, number>) {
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
      turns: [{ idx: 0, role: 'party', text: 'Is the workshop open on Saturday?' }],
    },
  });
  const result = {
    score: 70,
    areas: Object.entries(areas).map(([area, score]) => ({ area, weight: 10, score, measured: score, marks: [] })),
  };
  await store.run(
    "insert into call_scores (call_id, score, judge_model, judged_at, result) values (?, 70, 'llm.fake', ?, ?)",
    [id, startedAt, JSON.stringify(result)],
  );
}

async function everything(store: ReceptionistStore): Promise<unknown> {
  const tables = await store.all<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
  );
  const out: Record<string, unknown> = {};
  for (const { name } of tables) out[name] = await store.all(`select * from "${name}"`);
  return out;
}

const later = (i: number) => new Date(Date.now() + 60_000 * (i + 1)).toISOString();

function fake() {
  const requests: RestateRequest[] = [];
  const restater: Restater = {
    async restate(request) {
      requests.push(request);
      // A careless model that repeats the stored note word for word.
      if (request.kind === 'style_note') return { answer: { text: request.note }, costCents: 2 };
      return { answer: { question: 'purpose', text: GENERAL }, costCents: 2 };
    },
  };
  return { restater, requests };
}

describe('S23.27 prepareLessons', () => {
  it("restates one receptionist's candidates with its questions, its budget and the install's index", async () => {
    const h = await settingsHome();
    await h.storeRuleBlock('studio', 'screening', {
      version: 1,
      questions: [
        { id: 'name', ask: 'Who do I have the pleasure of speaking with?', required: true },
        { id: 'reason', ask: 'What brings you to us today?', required: true },
      ],
    });
    const registry = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, registry);
    onCleanup(async () => {
      await stores.closeAll();
      await registry.close();
    });
    const studio = await stores.get(slug('studio'));
    await call(studio, 'call-0', '2026-01-01T10:00:00.000Z', { moving_on: 52, answering: 40 });
    await improveStore(studio, { actor: 'system', via: 'cli' }, 'call-0').apply(
      { 'improve.style_notes': [NOTE] },
      { area: 'moving_on', from: 52, to: 66 },
    );
    await improveStore(studio, { actor: 'system', via: 'cli' }, 'call-0').apply(
      { 'improve.question_order': ['reason', 'name'] },
      { area: 'answering', from: 40, to: 60 },
    );
    for (let i = 0; i < HELD_CALLS_MIN; i += 1)
      await call(studio, `call-${i + 1}`, later(i), { moving_on: 66, answering: 60 });
    await createCallRecordsAccess(studio).reviewCall('call-1', {
      rating: 'good',
      note: '',
      tags: [],
      areas: { ending: 90 },
      at: later(10),
    });
    await call(studio, 'call-judged', later(11), { ending: 50 });
    await createCallRecordsAccess(studio).reviewCall('call-judged', {
      rating: 'good',
      note: '',
      tags: [],
      areas: { ending: 80 },
      at: later(12),
    });
    await h.storeBlock('studio', 'improve', {
      ...((await h.stored('studio')).document as { improve: object }).improve,
      budget_cents: 3,
    });

    const before = await everything(studio);
    const { restater, requests } = fake();
    const result = await prepareLessons(h.home, studio, restater);
    expect(await everything(studio)).toEqual(before);

    // Spend 2 then 4: the budget of 3 is reached after the second model call, and nothing is left to ask.
    expect(requests).toEqual([
      { kind: 'style_note', area: 'moving_on', score_before: 52, score_after: 66, note: NOTE },
      {
        kind: 'question_pattern',
        area: 'answering',
        score_before: 40,
        score_after: 60,
        order_before: ['Who do I have the pleasure of speaking with?', 'What brings you to us today?'],
        order_after: ['What brings you to us today?', 'Who do I have the pleasure of speaking with?'],
      },
    ]);
    expect(result.spentCents).toBe(4);
    // The note repeats what the receptionist stored, so its own index refuses it.
    expect(result.refused).toEqual([
      {
        from: 'v1',
        kind: 'style_note',
        refused: expect.arrayContaining([{ layer: 'private', field: 'text', rule: 'run' }]),
      },
    ]);
    expect(result.lessons.map(({ from, lesson }) => [from, lesson.kind])).toEqual([
      ['v2', 'question_pattern'],
      ['call-judged', 'scoring_correction'],
    ]);
    expect(JSON.stringify(result)).not.toContain('gutter');
  });

  it('stops before the first model call with a budget of 0', async () => {
    const h = await settingsHome();
    const registry = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, registry);
    onCleanup(async () => {
      await stores.closeAll();
      await registry.close();
    });
    const studio = await stores.get(slug('studio'));
    await call(studio, 'call-0', '2026-01-01T10:00:00.000Z', { moving_on: 52 });
    await improveStore(studio, { actor: 'system', via: 'cli' }, 'call-0').apply(
      { 'improve.style_notes': [NOTE] },
      { area: 'moving_on', from: 52, to: 66 },
    );
    for (let i = 0; i < HELD_CALLS_MIN; i += 1) await call(studio, `call-${i + 1}`, later(i), { moving_on: 66 });
    await h.storeBlock('studio', 'improve', {
      ...((await h.stored('studio')).document as { improve: object }).improve,
      budget_cents: 0,
    });
    const { restater, requests } = fake();
    const result = await prepareLessons(h.home, studio, restater);
    expect(requests).toEqual([]);
    expect(result.stopped).toBe('budget');
    expect(result.skipped).toEqual([{ from: 'v1', kind: 'style_note', why: 'budget' }]);
  });
});
