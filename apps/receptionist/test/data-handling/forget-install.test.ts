// S8.05: Given a person forgotten after the migration, rows under both the new and the old ids
// are gone in every receptionist file.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MemoryCapability } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryBuiltinDescriptor } from '../../src/adapters/memory/builtin/index.js';
import { createReceptionist, initInstance } from '../../src/core/init.js';
import { erasePerson } from '../../src/data-handling/erase.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { CONTACT_SALT_KEY } from '../../src/store/contact-salt.js';
import { openReceptionistStore } from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug } from '../store/fixtures.js';

const CALLER_PHONE = '+13035550189';
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('forget after migration (S8.05)', () => {
  it('erases rows under both new and old contact ids across every receptionist file', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-s8-05-')) as HomePath;
    dirs.push(home);
    const desks = [slug('front'), slug('sales')] as const;
    await initInstance(home, { slug: desks[0], brand: `Example ${desks[0]}`, blurb: `Desk ${desks[0]}` });
    await createReceptionist(home, { slug: desks[1], brand: `Example ${desks[1]}`, blurb: `Desk ${desks[1]}` });

    const sys = await openSystemStore(home);
    try {
      const newContactId = contactIdFor(sys.contactSalt, 'phone', CALLER_PHONE);
      const now = '2026-12-15T11:00:00.000Z';

      for (const d of desks) {
        const oldSalt = `legacy-salt-${d}`;
        const oldContactId = contactIdFor(oldSalt, 'phone', CALLER_PHONE);
        const store = await openReceptionistStore(home, d, sys);
        try {
          // Simulate a migrated receptionist that still has an old-id call and a new-id call,
          // linked via old_contact_ids.
          await store.run('delete from meta where key = ?', [CONTACT_SALT_KEY]);
          await store.run(
            'insert into old_contact_ids (old_contact_id, new_contact_id, migrated_at) values (?, ?, ?)',
            [oldContactId, newContactId, now],
          );
          await store.run(
            `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state, summary)
             values ('call-new', ?, ?, ?, 'channel.phone-twilio', 'voice.livekit', 'llm.openai', 'hash1', 'message_taken', '{}', '{}', 'off', 'New call')`,
            [newContactId, now, now],
          );
          await store.run(
            `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state, summary)
             values ('call-old', ?, ?, ?, 'channel.phone-twilio', 'voice.livekit', 'llm.openai', 'hash1', 'message_taken', '{}', '{}', 'off', 'Old call')`,
            [oldContactId, now, now],
          );

          const descriptor = createMemoryBuiltinDescriptor();
          const storage = createSqliteScopeStorage(store, descriptor.id);
          const memory = (await descriptor.create(
            { id: d, secrets: { get: async () => undefined }, storage } as never,
            descriptor.settingsSchema.parse({}),
          )) as MemoryCapability;

          const result = await erasePerson(
            {
              db: store,
              receptionistId: store.receptionistId,
              dir: join(home, 'receptionists', d),
              adapterId: descriptor.id,
              memory,
              ownGraph: true,
              salt: sys.contactSalt,
              erasers: () => undefined,
              now: () => new Date(now),
            },
            { phone: CALLER_PHONE },
            { actor: 'operator', via: 'cli' },
          );
          expect(result.found).toBe(true);
          expect(result.erased.calls).toBe(2);

          const remainingCalls = await store.all('select id from calls');
          expect(remainingCalls).toEqual([]);
          const remainingOldIds = await store.all('select old_contact_id from old_contact_ids');
          expect(remainingOldIds).toEqual([]);
        } finally {
          await store.close();
        }
      }
    } finally {
      await sys.close();
    }
  });

  it('S8.13: erases a person from the install memory store and every receptionist file', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-s8-13-')) as HomePath;
    dirs.push(home);
    const desks = [slug('front'), slug('sales')] as const;
    await initInstance(home, { slug: desks[0], brand: 'Example Front', blurb: 'Front' });
    await createReceptionist(home, { slug: desks[1], brand: 'Example Sales', blurb: 'Sales' });

    const sys = await openSystemStore(home);
    try {
      const contactId = contactIdFor(sys.contactSalt, 'phone', CALLER_PHONE);
      const now = '2026-12-15T11:00:00.000Z';

      for (const d of desks) {
        const store = await openReceptionistStore(home, d, sys);
        try {
          const descriptor = createMemoryBuiltinDescriptor();
          const storage = createSqliteScopeStorage(store, descriptor.id);
          const memory = (await descriptor.create(
            { id: d, secrets: { get: async () => undefined }, storage } as never,
            descriptor.settingsSchema.parse({}),
          )) as MemoryCapability;

          await memory.put(
            'card',
            { v: 1, lines: [] },
            {
              contact: { contactId, assurance: 'carrier_attested' },
              scope: 'install',
              sourceReceptionistId: store.receptionistId,
              visibility: 'private',
              provenance: 'summary',
            },
          );
          await memory.putConversation?.(
            { contactId, assurance: 'carrier_attested' },
            {
              conversationId: `conv-${d}`,
              startedAt: now,
              channel: 'phone',
              sourceReceptionistId: store.receptionistId,
              turns: [{ role: 'party', text: 'Forget me from install memory' }],
            },
          );
          await store.installMemory?.setLastReceptionist(contactId, store.receptionistId, now);

          await erasePerson(
            {
              db: store,
              receptionistId: store.receptionistId,
              dir: join(home, 'receptionists', d),
              adapterId: descriptor.id,
              memory,
              ownGraph: true,
              salt: sys.contactSalt,
              erasers: () => undefined,
              now: () => new Date(now),
            },
            { phone: CALLER_PHONE },
            { actor: 'operator', via: 'cli' },
          );

          expect(
            await store.installMemory?.all('select * from memory_conversations where contact_id = ?', [contactId]),
          ).toEqual([]);
          expect(
            await store.installMemory?.all('select * from caller_last_receptionist where contact_id = ?', [contactId]),
          ).toEqual([]);
          expect(
            await store.installMemory?.all('select * from conversation_vectors where contact_id = ?', [contactId]),
          ).toEqual([]);
        } finally {
          await store.close();
        }
      }
    } finally {
      await sys.close();
    }
  });
});
