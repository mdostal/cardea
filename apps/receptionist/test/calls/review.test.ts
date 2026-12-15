// S7.10 (s7-call-review): Given a finished call, when it is reviewed, then the review is stored
// and listed with its tags, and can be filtered by rating and tag.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { callsReviewOperation, callsReviewsOperation } from '../../src/operations/ops/calls-review.js';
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

async function createFixtureStore() {
  const dir = await mkdtemp(join(tmpdir(), 'cardea-call-review-'));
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
    outcome: { kind: 'forwarded', targetId: 'studio-desk', mode: 'simulated', reached: 'yes' },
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
        { idx: 0, role: 'party', text: 'Hello, I have a project.' },
        { idx: 1, role: 'assistant', text: 'I will put you through.' },
      ],
    },
  });

  await recordCall(store, {
    callId: 'call-2',
    contactId: 'ct_bbbbbbbbbbbbbbbbbbbbbbbb',
    outcome: { kind: 'ended', why: 'completed' },
    endedAt: '2026-01-02T11:05:00.000Z',
    facts: {
      startedAt: '2026-01-02T11:00:00.000Z',
      channelId: 'channel.console',
      runtimeId: 'text',
      modelId: 'llm.scripted',
      rulesHash: 'a'.repeat(64),
      counters: { turns: 2 },
      recordingState: 'on',
      turns: [
        { idx: 0, role: 'party', text: 'Can I book Tuesday?' },
        { idx: 1, role: 'assistant', text: 'Sorry, I cannot help.' },
      ],
    },
  });

  return { dir, store, access };
}

describe('S7.10 call review storage and listing', () => {
  it('stores a review with rating, note and tags, updates it, and filters by rating and tag', async () => {
    const { dir, store, access } = await createFixtureStore();
    try {
      const ctx = createOperationContext({
        home: dir as HomePath,
        via: 'cli',
        scopes: ['read', 'write'],
        services: {
          callRecords: async () => access,
        } as never,
      });

      const reviewed1 = await callsReviewOperation.handler(
        ctx,
        callsReviewOperation.input.parse({
          slug: 'front' as Slug,
          id: 'call-1',
          rating: 'good',
          note: 'Clear screening and smooth handoff.',
          tags: ['pitch', 'tone'],
        }),
      );
      expect(reviewed1.review.call_id).toBe('call-1');
      expect(reviewed1.review.rating).toBe('good');
      expect(reviewed1.review.note).toBe('Clear screening and smooth handoff.');
      expect(reviewed1.review.tags).toEqual(['pitch', 'tone']);

      const reviewed2 = await callsReviewOperation.handler(
        ctx,
        callsReviewOperation.input.parse({
          slug: 'front' as Slug,
          id: 'call-2',
          rating: 'needs_work',
          note: 'Missed the booking request.',
          tags: 'booking,memory',
        }),
      );
      expect(reviewed2.review.rating).toBe('needs_work');
      expect(reviewed2.review.tags).toEqual(['booking', 'memory']);

      const all = await callsReviewsOperation.handler(
        ctx,
        callsReviewsOperation.input.parse({
          slug: 'front' as Slug,
          limit: 50,
        }),
      );
      expect(all.reviews).toHaveLength(2);

      const needsWork = await callsReviewsOperation.handler(
        ctx,
        callsReviewsOperation.input.parse({
          slug: 'front' as Slug,
          rating: 'needs_work',
          limit: 50,
        }),
      );
      expect(needsWork.reviews.map((r) => r.call_id)).toEqual(['call-2']);

      const byTag = await callsReviewsOperation.handler(
        ctx,
        callsReviewsOperation.input.parse({
          slug: 'front' as Slug,
          tag: 'tone',
          limit: 50,
        }),
      );
      expect(byTag.reviews.map((r) => r.call_id)).toEqual(['call-1']);
      expect(byTag.reviews[0]?.tags).toEqual(['pitch', 'tone']);
    } finally {
      await store.close();
    }
  });
});
