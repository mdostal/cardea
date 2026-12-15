// S8.10, S8.11, S8.12: Install-wide caller memory (`<home>/install/memory.db`, D58).
// - S8.10: Given a caller who talked to A, when they call B of the same install, B's memory part holds A's card lines.
// - S8.11: Given `callers.shared_memory` off, when they call B, B sees nothing written by A.
// - S8.12: Given a call at A that was not vouched for, when the caller calls B, nothing of it is at B.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContactRef, ContentPart, LlmRequest, MemoryCapability } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryBuiltinDescriptor } from '../../src/adapters/memory/builtin/index.js';
import { applyChanges, CARD_KEY, type CallerCard, EMPTY_CARD, mergeCards } from '../../src/calls/card.js';
import { createCallHost } from '../../src/calls/host.js';
import { createRecallIndex } from '../../src/calls/recall-index.js';
import { createReceptionist, initInstance } from '../../src/core/init.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { installKeepReceptionist, installSharedMemory, readInstallDocument } from '../../src/settings/install.js';
import { migrateToInstallMemory } from '../../src/store/migrate-install-memory.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug } from '../store/fixtures.js';
import { drain, engineConfig, fakeLlm, partyTurn } from './support.js';

const CALLER_PHONE = '+15550100999';
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function memoryPartsOf(req: LlmRequest<unknown> | undefined): string[] {
  if (req === undefined) return [];
  return req.input.context
    .filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text' && p.origin === 'memory')
    .map((p) => p.text);
}

describe('install-wide caller memory (S8.10, S8.11, S8.12)', () => {
  it('S8.10: B sees A card lines when a vouched caller calls B of the same install', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-s8-10-')) as HomePath;
    dirs.push(home);
    const deskA = slug('desk-a');
    const deskB = slug('desk-b');
    await initInstance(home, { slug: deskA, brand: 'Example A', blurb: 'Desk A' });
    await createReceptionist(home, { slug: deskB, brand: 'Example B', blurb: 'Desk B' });

    const sys = await openSystemStore(home);
    const stores = new ReceptionistStores(home, sys);
    try {
      const storeA = await stores.get(deskA);
      const storeB = await stores.get(deskB);
      const descriptor = createMemoryBuiltinDescriptor();
      const memA = (await descriptor.create(
        {
          id: deskA,
          secrets: { get: async () => undefined },
          storage: createSqliteScopeStorage(storeA, descriptor.id),
        } as never,
        descriptor.settingsSchema.parse({}),
      )) as MemoryCapability;
      const memB = (await descriptor.create(
        {
          id: deskB,
          secrets: { get: async () => undefined },
          storage: createSqliteScopeStorage(storeB, descriptor.id),
        } as never,
        descriptor.settingsSchema.parse({}),
      )) as MemoryCapability;

      expect(memA.features().installScope).toBe(true);
      expect(memB.features().installScope).toBe(true);

      const contact: ContactRef = {
        contactId: contactIdFor(sys.contactSalt, 'phone', CALLER_PHONE),
        assurance: 'carrier_attested',
      };

      const card: CallerCard = applyChanges(
        EMPTY_CARD,
        [{ op: 'add', kind: 'project', name: 'maple desk', value: 'delivery on 24 March', by: 'the caller' }],
        { id: 'call-a-1', endedAt: '2026-12-15T10:00:00.000Z', receptionistId: storeA.receptionistId },
      );
      await memA.put(CARD_KEY, card, {
        contact,
        scope: 'install',
        sourceReceptionistId: storeA.receptionistId,
        visibility: 'private',
        provenance: 'summary',
      });

      const llm = fakeLlm({ action: 'reply', text: 'Hello, how can I help?' });
      const hostB = createCallHost({
        engine: engineConfig(llm),
        memory: memB,
        receptionistId: storeB.receptionistId,
        sharedMemory: storeB.sharedMemory,
        finish: {
          summary: { llm: fakeLlm({ summary: 'ok' }) },
          sink: { record: async () => {} },
          newMessageId: () => 'm1',
          now: () => '2026-12-15T11:00:00.000Z',
        },
        newSessionId: () => 'sess-b-1',
      });

      const live = await hostB.begin({ channelSessionRef: 'ref-b-1', contact });
      await drain(live.handler(partyTurn(live.sessionId, contact, 'Hi, checking on my desk.'), live.signal));

      expect(llm.requests.length).toBeGreaterThanOrEqual(1);
      const memText = memoryPartsOf(llm.requests[0]).join('\n');
      expect(memText).toContain('maple desk');
      expect(memText).toContain('delivery on 24 March');
    } finally {
      await stores.closeAll();
      await sys.close();
    }
  });

  it('S8.11: with callers.shared_memory off, B sees nothing written by A', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-s8-11-')) as HomePath;
    dirs.push(home);
    const deskA = slug('desk-a');
    const deskB = slug('desk-b');
    await initInstance(home, { slug: deskA, brand: 'Example A', blurb: 'Desk A' });
    await createReceptionist(home, { slug: deskB, brand: 'Example B', blurb: 'Desk B' });

    const sys = await openSystemStore(home);
    const stores = new ReceptionistStores(home, sys);
    try {
      await sys.setInstallSetting('callers.shared_memory', 'false', { surface: 'cli' });
      const doc = await readInstallDocument(sys);
      expect(doc.callers?.shared_memory).toBe(false);
      expect(doc.callers?.keep_receptionist).toBe(true);
      expect(installSharedMemory(await sys.installSettings())).toBe(false);
      expect(installKeepReceptionist(await sys.installSettings())).toBe(true);

      const storeA = await stores.get(deskA);
      const storeB = await stores.get(deskB);
      const descriptor = createMemoryBuiltinDescriptor();
      const memA = (await descriptor.create(
        {
          id: deskA,
          secrets: { get: async () => undefined },
          storage: createSqliteScopeStorage(storeA, descriptor.id),
        } as never,
        descriptor.settingsSchema.parse({}),
      )) as MemoryCapability;
      const memB = (await descriptor.create(
        {
          id: deskB,
          secrets: { get: async () => undefined },
          storage: createSqliteScopeStorage(storeB, descriptor.id),
        } as never,
        descriptor.settingsSchema.parse({}),
      )) as MemoryCapability;

      const contact: ContactRef = {
        contactId: contactIdFor(sys.contactSalt, 'phone', CALLER_PHONE),
        assurance: 'carrier_attested',
      };

      const card: CallerCard = applyChanges(
        EMPTY_CARD,
        [{ op: 'add', kind: 'project', name: 'oak table', value: 'custom stain', by: 'the caller' }],
        { id: 'call-a-2', endedAt: '2026-12-15T10:00:00.000Z', receptionistId: storeA.receptionistId },
      );
      await memA.put(CARD_KEY, card, {
        contact,
        scope: 'install',
        sourceReceptionistId: storeA.receptionistId,
        visibility: 'private',
        provenance: 'summary',
      });

      const llm = fakeLlm({ action: 'reply', text: 'Hello, how can I help?' });
      const hostB = createCallHost({
        engine: engineConfig(llm),
        memory: memB,
        receptionistId: storeB.receptionistId,
        sharedMemory: storeB.sharedMemory,
        finish: {
          summary: { llm: fakeLlm({ summary: 'ok' }) },
          sink: { record: async () => {} },
          newMessageId: () => 'm1',
          now: () => '2026-12-15T11:00:00.000Z',
        },
        newSessionId: () => 'sess-b-2',
      });

      const live = await hostB.begin({ channelSessionRef: 'ref-b-2', contact });
      await drain(live.handler(partyTurn(live.sessionId, contact, 'Hi, checking on my table.'), live.signal));

      expect(llm.requests.length).toBeGreaterThanOrEqual(1);
      const memText = memoryPartsOf(llm.requests[0]).join('\n');
      expect(memText).not.toContain('oak table');
      expect(memText).not.toContain('custom stain');
    } finally {
      await stores.closeAll();
      await sys.close();
    }
  });

  it('S8.12: an unvouched call at A writes nothing that B can see', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-s8-12-')) as HomePath;
    dirs.push(home);
    const deskA = slug('desk-a');
    const deskB = slug('desk-b');
    await initInstance(home, { slug: deskA, brand: 'Example A', blurb: 'Desk A' });
    await createReceptionist(home, { slug: deskB, brand: 'Example B', blurb: 'Desk B' });

    const sys = await openSystemStore(home);
    const stores = new ReceptionistStores(home, sys);
    try {
      const storeA = await stores.get(deskA);
      const storeB = await stores.get(deskB);
      const descriptor = createMemoryBuiltinDescriptor();
      const memA = (await descriptor.create(
        {
          id: deskA,
          secrets: { get: async () => undefined },
          storage: createSqliteScopeStorage(storeA, descriptor.id),
        } as never,
        descriptor.settingsSchema.parse({}),
      )) as MemoryCapability;
      const memB = (await descriptor.create(
        {
          id: deskB,
          secrets: { get: async () => undefined },
          storage: createSqliteScopeStorage(storeB, descriptor.id),
        } as never,
        descriptor.settingsSchema.parse({}),
      )) as MemoryCapability;

      const contactId = contactIdFor(sys.contactSalt, 'phone', CALLER_PHONE);
      const claimed: ContactRef = { contactId, assurance: 'claimed' };
      const attested: ContactRef = { contactId, assurance: 'carrier_attested' };

      // Unvouched call at A: put is refused and recall-index skips it.
      await expect(
        memA.put(CARD_KEY, EMPTY_CARD, { contact: claimed, scope: 'install', visibility: 'private' }),
      ).rejects.toThrow();

      await storeA.run(
        `insert into calls (id, contact_id, caller_assurance, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state, summary)
         values ('call-unvouched', ?, 'claimed', '2026-12-15T10:00:00.000Z', '2026-12-15T10:05:00.000Z', 'channel.phone-twilio', 'voice.livekit', 'llm.openai', 'h1', 'message_taken', '{}', '{}', 'off', 'Unvouched call')`,
        [contactId],
      );
      await storeA.run(
        `insert into call_turns (call_id, idx, role, text) values ('call-unvouched', 0, 'party', 'Secret unvouched project zeppelin')`,
      );

      const idx = createRecallIndex({
        store: storeA,
        installMemory: storeA.installMemory,
        receptionistId: storeA.receptionistId,
        memory: memA,
      });
      await idx.add('call-unvouched');

      expect(await memB.get(CARD_KEY, { contact: attested, scope: 'install' })).toBeUndefined();
      expect(await memB.recall?.(attested, 'zeppelin')).toEqual([]);
    } finally {
      await stores.closeAll();
      await sys.close();
    }
  });

  it('merges cards from two receptionists during migration while keeping each source receptionist', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cardea-s8-migrate-')) as HomePath;
    dirs.push(home);
    const deskA = slug('desk-a');
    const deskB = slug('desk-b');
    await initInstance(home, { slug: deskA, brand: 'Example A', blurb: 'Desk A' });
    await createReceptionist(home, { slug: deskB, brand: 'Example B', blurb: 'Desk B' });

    const sys = await openSystemStore(home);
    const stores = new ReceptionistStores(home, sys);
    try {
      const storeA = await stores.get(deskA);
      const storeB = await stores.get(deskB);
      const installMemory = await stores.installMemory();
      const contactId = contactIdFor(sys.contactSalt, 'phone', CALLER_PHONE);

      const cardA = applyChanges(
        EMPTY_CARD,
        [{ op: 'add', kind: 'project', name: 'desk', value: 'maple', by: 'the caller' }],
        { id: 'c-a', endedAt: '2026-12-14T10:00:00.000Z' },
      );
      const cardB = applyChanges(
        EMPTY_CARD,
        [{ op: 'add', kind: 'preference', name: 'callback', value: 'mornings only', by: 'the caller' }],
        { id: 'c-b', endedAt: '2026-12-15T10:00:00.000Z' },
      );

      const kvKey = `memory.builtin/e:${JSON.stringify([contactId, CARD_KEY])}`;
      await storeA.run('insert or replace into adapter_kv (key, value) values (?, ?)', [
        kvKey,
        JSON.stringify({ v: 1, value: cardA, visibility: 'private', provenance: 'summary' }),
      ]);
      await storeB.run('insert or replace into adapter_kv (key, value) values (?, ?)', [
        kvKey,
        JSON.stringify({ v: 1, value: cardB, visibility: 'private', provenance: 'summary' }),
      ]);

      // Clear migration markers to simulate pre-migration state and run migration for both receptionists.
      await installMemory.run("delete from meta where key like 'migrated_install_memory:%'");
      await migrateToInstallMemory({ store: storeA, installMemory, receptionistId: storeA.receptionistId });
      await migrateToInstallMemory({ store: storeB, installMemory, receptionistId: storeB.receptionistId });

      const merged = mergeCards([
        { receptionistId: storeA.receptionistId, card: cardA },
        { receptionistId: storeB.receptionistId, card: cardB },
      ]);
      expect(merged.lines).toHaveLength(2);
      expect(merged.lines[0]?.receptionist).toBe(storeA.receptionistId);
      expect(merged.lines[1]?.receptionist).toBe(storeB.receptionistId);

      const row = await installMemory.get<{ value: string }>('select value from adapter_kv where key = ?', [kvKey]);
      expect(row).toBeDefined();
      const parsed = JSON.parse(row?.value ?? '{}') as { value: CallerCard };
      expect(parsed.value.lines).toHaveLength(2);
      expect(parsed.value.lines.map((l) => l.receptionist)).toEqual([storeA.receptionistId, storeB.receptionistId]);

      // last_receptionist round-trips on installMemory.
      await installMemory.setLastReceptionist(contactId, storeB.receptionistId);
      expect(await installMemory.getLastReceptionist(contactId)).toBe(storeB.receptionistId);
    } finally {
      await stores.closeAll();
      await sys.close();
    }
  });
});
