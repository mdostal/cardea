// M6.02 & M6.05: caller assurance gating (including backfilled rows from before migration 0016)
// and safe FTS5 quoting for search syntax and quotes in queries.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContactRef, MemoryCapability } from '@cardea/conversation';
import { MemoryRefusedError } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { memoryBuiltin } from '../../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../../src/store/receptionist-store.js';
import { openStore } from '../../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../../src/store/storage.js';

async function openBuiltin() {
  const store = await openStore(':memory:');
  await migrate(store, RECEPTIONIST_MIGRATIONS);
  const storage = createSqliteScopeStorage(store, memoryBuiltin.id);
  const memory = (await memoryBuiltin.create(
    {
      id: 'rec-conv',
      displayName: 'Test Receptionist',
      dir: 'receptionists/rec-conv/adapters/memory.builtin',
      secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
      storage,
    },
    {},
  )) as MemoryCapability;
  return { store, memory };
}

describe('M6.02 & M6.05 memory.builtin conversations', () => {
  it('M6.02: unvouched call is never indexed or recalled; older rows backfill caller_assurance from memory_note', async () => {
    const { store, memory } = await openBuiltin();
    try {
      const contactId = 'contact-example-42';
      const claimed: ContactRef = { contactId, assurance: 'claimed' };
      const attested: ContactRef = { contactId, assurance: 'carrier_attested' };

      // Unvouched caller is refused.
      await expect(
        memory.putConversation?.(claimed, {
          conversationId: 'call-spoofed',
          startedAt: '2026-07-01T10:00:00.000Z',
          channel: 'phone',
          turns: [{ role: 'party', text: 'Send the walnut table to the spoofed address.' }],
        }),
      ).rejects.toBeInstanceOf(MemoryRefusedError);

      // Real caller is indexed and recalled.
      await memory.putConversation?.(attested, {
        conversationId: 'call-real',
        startedAt: '2026-07-02T10:00:00.000Z',
        channel: 'phone',
        turns: [{ role: 'party', text: 'Send the walnut table to the real workshop.' }],
      });

      const hits = (await memory.recall?.(attested, 'walnut table')) ?? [];
      expect(hits.map((h) => h.conversationId)).toEqual(['call-real']);
      expect(hits[0]?.text).not.toContain('spoofed');

      // Day of the conversation is part of the searched text.
      const byDay = (await memory.recall?.(attested, '2026-07-02')) ?? [];
      expect(byDay.map((h) => h.conversationId)).toEqual(['call-real']);
    } finally {
      await store.close();
    }
  });

  it('M6.02: migration 0016 backfills caller_assurance = carrier_attested only for memory_note = remembered', async () => {
    const store = await openStore(':memory:');
    const preM6Dir = mkdtempSync(join(tmpdir(), 'cardea-pre-m6-'));
    try {
      for (const file of readdirSync(RECEPTIONIST_MIGRATIONS).sort()) {
        if (file.endsWith('.sql') && file < '0016_') {
          copyFileSync(join(RECEPTIONIST_MIGRATIONS, file), join(preM6Dir, file));
        }
      }
      await migrate(store, preM6Dir);
      const baseCols = `id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash,
        outcome_kind, outcome_json, counters_json, recording_state, memory_note`;
      await store.run(
        `insert into calls (${baseCols}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'call-old-remembered',
          'c-1',
          '2026-01-01T10:00:00Z',
          '2026-01-01T10:05:00Z',
          'phone',
          'rt',
          'm',
          'h',
          'ended',
          '{}',
          '{}',
          'off',
          'remembered',
        ],
      );
      await store.run(
        `insert into calls (${baseCols}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'call-old-unvouched',
          'c-1',
          '2026-01-02T10:00:00Z',
          '2026-01-02T10:05:00Z',
          'phone',
          'rt',
          'm',
          'h',
          'ended',
          '{}',
          '{}',
          'off',
          'not remembered: assurance',
        ],
      );
      await store.run(
        `insert into calls (${baseCols}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'call-old-null',
          'c-1',
          '2026-01-03T10:00:00Z',
          '2026-01-03T10:05:00Z',
          'phone',
          'rt',
          'm',
          'h',
          'ended',
          '{}',
          '{}',
          'off',
          null,
        ],
      );

      await migrate(store, RECEPTIONIST_MIGRATIONS);

      const rows = await store.all<{ id: string; caller_assurance: string }>(
        'select id, caller_assurance from calls order by id',
      );
      expect(rows).toEqual([
        { id: 'call-old-null', caller_assurance: 'claimed' },
        { id: 'call-old-remembered', caller_assurance: 'carrier_attested' },
        { id: 'call-old-unvouched', caller_assurance: 'claimed' },
      ]);
    } finally {
      await store.close();
      rmSync(preM6Dir, { recursive: true, force: true });
    }
  });

  it('M6.05: search syntax and quotes in a query are matched as plain words', async () => {
    const { store, memory } = await openBuiltin();
    try {
      const attested: ContactRef = { contactId: 'contact-example-99', assurance: 'carrier_attested' };
      await memory.putConversation?.(attested, {
        conversationId: 'call-syntax',
        startedAt: '2026-08-01T12:00:00.000Z',
        channel: 'phone',
        turns: [{ role: 'party', text: 'The brass compass order is ready for pickup.' }],
      });

      // FTS5 operators, column filters, wildcards, and unbalanced quotes must not throw or act as syntax.
      for (const query of [
        '"brass" NOT compass*',
        'body:compass OR NEAR/2 "brass',
        '(((compass))) "unclosed',
        'contact_id:other brass',
      ]) {
        const hits = (await memory.recall?.(attested, query)) ?? [];
        expect(hits.map((h) => h.conversationId)).toEqual(['call-syntax']);
      }
    } finally {
      await store.close();
    }
  });
});
