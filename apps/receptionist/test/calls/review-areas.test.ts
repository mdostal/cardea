// S23.15 (s23-candidates): a person's review may score each scorecard area, as an object on the API and MCP or as
// `area=score,...` on the command line. The scores are kept with the review and returned by calls.review,
// calls.reviews and calls.score; an unknown area or a score outside 0 to 100 is refused. Invented call only.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { callsScoreOperation } from '../../src/operations/ops/calls-judge.js';
import { callsReviewOperation, callsReviewsOperation, parseAreas } from '../../src/operations/ops/calls-review.js';
import { OperationError } from '../../src/operations/registry.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openStore } from '../../src/store/sqlite.js';

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function opened() {
  const dir = await mkdtemp(join(tmpdir(), 'cardea-review-areas-'));
  dirs.push(dir);
  const raw = await openStore(join(dir, 'receptionist.db'));
  await migrate(raw, RECEPTIONIST_MIGRATIONS);
  const store: ReceptionistStore = {
    ...raw,
    receptionistId: '00000000-0000-4000-8000-000000000001',
    slug: 'front' as Slug,
  };
  const access = createCallRecordsAccess(store);
  await recordCall(store, {
    callId: 'call-1',
    contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
    outcome: { kind: 'ended', why: 'completed' },
    endedAt: '2026-01-02T10:05:00.000Z',
    facts: {
      startedAt: '2026-01-02T10:00:00.000Z',
      channelId: 'channel.console',
      runtimeId: 'text',
      modelId: 'llm.scripted',
      rulesHash: 'a'.repeat(64),
      counters: { turns: 2 },
      recordingState: 'on',
      turns: [
        { idx: 0, role: 'party', text: 'Is the studio open on Saturday?' },
        { idx: 1, role: 'assistant', text: 'I will take a message.' },
      ],
    },
  });
  const ctx = createOperationContext({
    home: dir as HomePath,
    via: 'cli',
    scopes: ['read', 'write', 'read_sensitive'],
    services: { callRecords: async () => access } as never,
  });
  const review = (input: Record<string, unknown>) =>
    callsReviewOperation.handler(
      ctx,
      callsReviewOperation.input.parse({ slug: 'front', id: 'call-1', rating: 'good', ...input }),
    );
  return { ctx, store, review };
}

describe('S23.15 scores per area in a review', () => {
  it('keeps an object of scores, returns them on calls.review, calls.reviews and calls.score', async () => {
    const { ctx, review } = await opened();
    const saved = await review({ areas: { manner: 40, ending: 90 } });
    expect(saved.review.areas).toEqual({ manner: 40, ending: 90 });

    const listed = await callsReviewsOperation.handler(
      ctx,
      callsReviewsOperation.input.parse({ slug: 'front', limit: 10 }),
    );
    expect(listed.reviews[0]?.areas).toEqual({ manner: 40, ending: 90 });

    const scored = await callsScoreOperation.handler(
      ctx,
      callsScoreOperation.input.parse({ slug: 'front', id: 'call-1' }),
    );
    expect(scored.review).toEqual({ rating: 'good', tags: [], note: '', areas: { manner: 40, ending: 90 } });
  });

  it('reads area=score,... from the command line', async () => {
    const { review } = await opened();
    expect((await review({ areas: 'manner=40, ending=90' })).review.areas).toEqual({ manner: 40, ending: 90 });
    expect(parseAreas('moving_on=0,answering=100')).toEqual({ moving_on: 0, answering: 100 });
    expect(parseAreas('')).toEqual({});
  });

  it('keeps the scores when a later review leaves them out, and clears them with an empty object', async () => {
    const { review } = await opened();
    await review({ areas: { notes: 15 } });
    expect((await review({ rating: 'needs_work', note: 'Missed the day.' })).review.areas).toEqual({ notes: 15 });
    expect((await review({ areas: {} })).review.areas).toEqual({});
  });

  it('a review without scores has none', async () => {
    const { review } = await opened();
    expect((await review({})).review.areas).toEqual({});
  });

  it('refuses an unknown area or a score outside 0 to 100, on either form', async () => {
    const { review, store } = await opened();
    expect(() =>
      callsReviewOperation.input.parse({ slug: 'front', id: 'call-1', rating: 'good', areas: { tone: 50 } }),
    ).toThrow();
    for (const areas of [{ manner: 101 }, { manner: -1 }, { manner: 50.5 }]) {
      expect(() => callsReviewOperation.input.parse({ slug: 'front', id: 'call-1', rating: 'good', areas })).toThrow();
    }
    for (const areas of ['tone=50', 'manner=101', 'manner=-1', 'manner=', 'manner', 'manner=5=6', 'manner=4.5']) {
      await expect(review({ areas })).rejects.toThrow(OperationError);
    }
    // Nothing was kept by a refused review.
    expect(await store.all('select call_id from call_reviews')).toEqual([]);
  });
});
