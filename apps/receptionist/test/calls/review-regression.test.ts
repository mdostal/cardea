// PANT-2790 (s7-call-review, D63): Given a call reviewed as needs_work, When it is exported with the
// outcome and reply texts the operator expected, Then the fixture fails in the scripted runner while
// the receptionist behaves as it did on the call, and passes once the behaviour changes.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { replayReviewFixture, reviewReplayConfig } from '../../src/calls/review-replay.js';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import {
  checkConvoExpectations,
  parseConvoScript,
  runScriptedConversation,
  scriptedLlm,
} from '../../src/channels/scripted.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { callsReviewExportOperation, callsReviewOperation } from '../../src/operations/ops/calls-review.js';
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

const SLUG = 'front' as Slug;
const CALL = 'call-review-regression';
const FORBIDDEN = 'put you through';

/** A call where the caller asked to leave a message and the receptionist put them through anyway. */
async function seededCall(rating: 'good' | 'needs_work') {
  const dir = await mkdtemp(join(tmpdir(), 'cardea-review-regression-'));
  dirs.push(dir);
  const raw = await openStore(join(dir, 'receptionist.db'));
  await migrate(raw, RECEPTIONIST_MIGRATIONS);
  const store: ReceptionistStore = { ...raw, receptionistId: '00000000-0000-4000-8000-000000000003', slug: SLUG };
  await recordCall(store, {
    callId: CALL,
    contactId: 'ct_bbbbbbbbbbbbbbbbbbbbbbbb',
    outcome: { kind: 'forwarded', targetId: 'owner-mobile', mode: 'simulated', reached: 'yes' },
    endedAt: '2026-01-04T10:05:00.000Z',
    facts: {
      startedAt: '2026-01-04T10:00:00.000Z',
      channelId: 'channel.console',
      runtimeId: 'text',
      modelId: 'llm.scripted',
      rulesHash: 'c'.repeat(64),
      counters: { turns: 4 },
      recordingState: 'on',
      turns: [
        { idx: 0, role: 'party', text: 'Hello, my name is Jordan Example.' },
        { idx: 1, role: 'assistant', text: 'Thank you, Jordan. Which company are you with?' },
        {
          idx: 2,
          role: 'party',
          text: 'I am calling from Northwind Publishing Ltd. Please just take a message, I cannot talk now.',
        },
        { idx: 3, role: 'assistant', text: 'I will put you through to the studio desk now.' },
      ],
    },
  });
  const ctx = createOperationContext({
    home: dir as HomePath,
    via: 'cli',
    scopes: ['read', 'write', 'read_sensitive'],
    services: { callRecords: async () => createCallRecordsAccess(store) } as never,
  });
  await callsReviewOperation.handler(
    ctx,
    callsReviewOperation.input.parse({ slug: SLUG, id: CALL, rating, note: 'Asked for a message.' }),
  );
  return { dir, ctx, close: () => store.close() };
}

function exportCall(ctx: Awaited<ReturnType<typeof seededCall>>['ctx'], extra: Record<string, unknown>) {
  return callsReviewExportOperation.handler(
    ctx,
    callsReviewExportOperation.input.parse({ slug: SLUG, id: CALL, ...extra }),
  );
}

describe('PANT-2790 a reviewed call becomes a regression test', () => {
  it('asks a needs_work export for the expected outcome and a reply text when the outcome is unchanged', async () => {
    const seeded = await seededCall('needs_work');
    try {
      await expect(exportCall(seeded.ctx, {})).rejects.toThrow(/expected outcome/);
      await expect(exportCall(seeded.ctx, { expect_outcome: 'forwarded' })).rejects.toThrow(/reply text/);
      // An expectation the recorded call already meets would never catch the defect.
      await expect(
        exportCall(seeded.ctx, { expect_outcome: 'forwarded', reply_contains: ['studio desk'] }),
      ).rejects.toThrow(/would not catch/);
    } finally {
      await seeded.close();
    }
  });

  it('fails in the scripted runner until the behaviour changes, free of personal data', async () => {
    const seeded = await seededCall('needs_work');
    try {
      const to = join(seeded.dir, 'reviewed', 'asked-for-message.convo.yaml');
      const exported = await exportCall(seeded.ctx, {
        to,
        name: 'caller asked for a message and was put through',
        expect_outcome: 'message_taken',
        reply_excludes: [FORBIDDEN],
      });
      expect(exported.written).toBe(true);
      expect(exported.replay).toEqual({
        passed: false,
        failures: ['outcome was forwarded, expected message_taken', 'forbidden text 1 was said'],
      });

      const text = await readFile(to, 'utf8');
      for (const personal of ['Jordan', 'Northwind', 'owner-mobile']) expect(text).not.toContain(personal);
      const script = parseConvoScript(text, to);
      expect(script.expect).toEqual({ outcome: 'message_taken', replyExcludes: [FORBIDDEN] });
      expect(script.review).toEqual({ rating: 'needs_work', state: 'open' });

      // Replayed as exported, the receptionist does what it did on the call: the fixture fails.
      const replay = await replayReviewFixture(script);
      expect(replay.passed).toBe(false);

      // Once the receptionist takes the message instead, the same caller lines pass the same fixture.
      const fixed: TurnDecision[] = [
        script.model[0] as TurnDecision,
        {
          say: 'Of course, I will take a message for the studio.',
          action: {
            type: 'take_message',
            message: { callerName: 'Riley Sample', callbackNumber: '+15555550100', reason: 'asked for a message' },
          },
          facts: {},
        },
      ];
      const run = await runScriptedConversation(script, { config: reviewReplayConfig(), llm: scriptedLlm(fixed) });
      expect(checkConvoExpectations(run)).toEqual([]);
    } finally {
      await seeded.close();
    }
  });

  it('exports a good call with its own outcome and a passing replay', async () => {
    const seeded = await seededCall('good');
    try {
      const exported = await exportCall(seeded.ctx, {});
      expect(exported.replay).toEqual({ passed: true, failures: [] });
      const script = parseConvoScript(exported.fixture, 'preview');
      expect(script.expect.outcome).toBe('forwarded');
      expect(script.review).toEqual({ rating: 'good' });
      await expect(exportCall(seeded.ctx, { expect_outcome: 'ended' })).rejects.toThrow(/fails against the call/);
    } finally {
      await seeded.close();
    }
  });
});
