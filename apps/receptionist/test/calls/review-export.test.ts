// S7.11 (s7-call-review): Given a reviewed call with a name, a number and an email,
// when it is exported, then the fixture holds only placeholders and parses as a conversation fixture.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PLACEHOLDER_ADDRESS,
  PLACEHOLDER_EMAIL,
  PLACEHOLDER_NAME,
  PLACEHOLDER_ORG,
  PLACEHOLDER_PHONE,
} from '../../src/calls/review-export.js';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import { parseConvoScript } from '../../src/channels/scripted.js';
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

describe('S7.11 call review export to conversation fixture', () => {
  it('replaces name, phone number, email, address and organisation with placeholders', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cardea-call-review-export-'));
    dirs.push(dir);
    const raw = await openStore(join(dir, 'receptionist.db'));
    await migrate(raw, RECEPTIONIST_MIGRATIONS);
    const store: ReceptionistStore = {
      ...raw,
      receptionistId: '00000000-0000-4000-8000-000000000002',
      slug: 'front' as Slug,
    };
    const access = createCallRecordsAccess(store);

    try {
      await recordCall(store, {
        callId: 'call-export-1',
        contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
        outcome: { kind: 'forwarded', targetId: 'studio-desk', mode: 'simulated', reached: 'yes' },
        endedAt: '2026-01-03T10:05:00.000Z',
        facts: {
          startedAt: '2026-01-03T10:00:00.000Z',
          channelId: 'channel.console',
          runtimeId: 'text',
          modelId: 'llm.scripted',
          rulesHash: 'b'.repeat(64),
          counters: { turns: 4 },
          recordingState: 'on',
          turns: [
            {
              idx: 0,
              role: 'party',
              text: 'Hello, my name is Jordan Example from Northwind Publishing Ltd.',
            },
            {
              idx: 1,
              role: 'assistant',
              text: 'Thank you, Jordan. How can we reach you?',
            },
            {
              idx: 2,
              role: 'party',
              text: 'Call me on +1-555-234-5678 or email jordan.example@northwind.example.org. Our office is at 42 Maple Street.',
            },
            {
              idx: 3,
              role: 'assistant',
              text: 'Thanks, I will put you through to the studio desk.',
            },
          ],
        },
        message: {
          id: 'msg-1',
          contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
          callerName: 'Jordan Example',
          callbackNumber: '+1-555-234-5678',
          reason: 'book design',
          summary: 'Jordan Example called.',
          summaryProvenance: 'summary',
          createdAt: '2026-01-03T10:05:00.000Z',
        },
      });

      const ctx = createOperationContext({
        home: dir as HomePath,
        via: 'cli',
        scopes: ['read', 'write', 'read_sensitive'],
        services: {
          callRecords: async () => access,
        } as never,
      });

      await callsReviewOperation.handler(
        ctx,
        callsReviewOperation.input.parse({
          slug: 'front' as Slug,
          id: 'call-export-1',
          rating: 'needs_work',
          note: 'Turn into a regression test.',
          tags: ['pitch'],
        }),
      );

      // Preview mode (no --to): returns redacted fixture without writing a file.
      const preview = await callsReviewExportOperation.handler(
        ctx,
        callsReviewExportOperation.input.parse({
          slug: 'front' as Slug,
          id: 'call-export-1',
          expect_outcome: 'message_taken',
        }),
      );
      expect(preview.written).toBe(false);
      expect(preview.file).toBeNull();

      // Write mode (--to): writes the fixture to a local file.
      const outPath = join(dir, 'exported.convo.yaml');
      const written = await callsReviewExportOperation.handler(
        ctx,
        callsReviewExportOperation.input.parse({
          slug: 'front' as Slug,
          id: 'call-export-1',
          to: outPath,
          expect_outcome: 'message_taken',
        }),
      );
      expect(written.written).toBe(true);
      expect(written.file).toBe(outPath);

      const fileText = await readFile(outPath, 'utf8');
      expect(fileText).toBe(preview.fixture);

      // Must contain none of the original personal details.
      expect(fileText).not.toContain('Jordan');
      expect(fileText).not.toContain('555-234-5678');
      expect(fileText).not.toContain('northwind.example.org');
      expect(fileText).not.toContain('42 Maple Street');
      expect(fileText).not.toContain('Northwind Publishing');

      // Must contain placeholders and parse cleanly as a conversation fixture.
      expect(fileText).toContain(PLACEHOLDER_NAME);
      expect(fileText).toContain(PLACEHOLDER_PHONE);
      expect(fileText).toContain(PLACEHOLDER_EMAIL);
      expect(fileText).toContain(PLACEHOLDER_ADDRESS);
      expect(fileText).toContain(PLACEHOLDER_ORG);

      const parsed = parseConvoScript(fileText, outPath);
      expect(parsed.caller).toHaveLength(2);
      expect(parsed.model).toHaveLength(2);
      // The fixture asserts the outcome the operator expected, not the one the call had.
      expect(parsed.expect.outcome).toBe('message_taken');
      expect(parsed.review).toEqual({ rating: 'needs_work', state: 'open' });
    } finally {
      await store.close();
    }
  });
});
