// PANT-3070: removing a receptionist erases its rows in the install contacts outbox, whatever their
// state, with `secure_delete` on, and the removal statement lists them. Another receptionist's rows stay.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { countByState, enqueue, markDropped, markSent } from '../../src/contacts-outbox/store.js';
import { type ContactProposal, contactProposalSchema } from '../../src/contracts/contacts-sink.js';
import type { HomePath } from '../../src/home/resolve.js';
import { removeReceptionist } from '../../src/lifecycle/remove.js';
import { INSTALL_DIR, INSTALL_MEMORY_DB, openInstallMemoryStore } from '../../src/store/install-memory-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeScratchTracker, seedReceptionist } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

const AT = '2026-12-19T10:00:00.000Z';
// What the other party said, distinctive enough to look for in the file's bytes.
const MARKER = 'Zebulon Quartzfeather';

const proposal = (slug: string, ref: string, name: string): ContactProposal =>
  contactProposalSchema.parse({
    source: { system: 'cardea', install: 'in_example', receptionist: slug, kind: 'call', ref, at: AT },
    cardeaContactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
    untrusted: { name, phones: ['+12025550147'] },
    trusted: { outcome: 'message_taken' },
  });

async function openMemory(home: HomePath) {
  const sys = await openSystemStore(home);
  try {
    return await openInstallMemoryStore(home, { instanceId: sys.instanceId });
  } finally {
    await sys.close();
  }
}

describe('receptionist.remove and the contacts outbox (PANT-3070)', () => {
  it('erases every row of the removed receptionist and lists them in the statement', async () => {
    const home = scratch('cardea-pant3070-home-') as HomePath;
    const first = await seedReceptionist(home, 'first', { routeId: 'route-first-1' });
    const second = await seedReceptionist(home, 'second', { routeId: 'route-second-1' });

    const memory = await openMemory(home);
    try {
      // One row in each state the removed receptionist can leave behind.
      const waiting = await enqueue(memory, {
        receptionistId: first.id,
        proposal: proposal('first', 'c1', MARKER),
        at: AT,
      });
      const sent = await enqueue(memory, {
        receptionistId: first.id,
        proposal: proposal('first', 'c2', MARKER),
        at: AT,
      });
      const dropped = await enqueue(memory, {
        receptionistId: first.id,
        proposal: proposal('first', 'c3', MARKER),
        at: AT,
      });
      if (sent.status !== 'queued' || dropped.status !== 'queued' || waiting.status !== 'queued') {
        throw new Error('not queued');
      }
      await markSent(memory, sent.id, { adapter: 'contacts_sink.test', record: 'rec-1', status: 'created' }, AT);
      await markDropped(memory, first.id, dropped.id, AT);
      await enqueue(memory, { receptionistId: second.id, proposal: proposal('second', 'c1', 'Sam Example'), at: AT });
    } finally {
      await memory.close();
    }

    const result = await removeReceptionist(home, { slug: first.slug, via: 'cli', now: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.contactProposalsRemoved).toBe(3);
    expect(
      result.statement.erased.some((line) => line.includes('contacts outbox') && line.includes('(3 erased)')),
    ).toBe(true);
    expect(result.statement.text).toContain('contacts outbox');

    const after = await openMemory(home);
    try {
      expect(await countByState(after, first.id)).toEqual({ waiting: 0, sent: 0, dropped: 0, failed: 0 });
      expect(await countByState(after, second.id)).toEqual({ waiting: 1, sent: 0, dropped: 0, failed: 0 });
    } finally {
      await after.close();
    }

    // secure_delete: what the other party said is gone from the file, not only from the table.
    const dbPath = join(home, INSTALL_DIR, INSTALL_MEMORY_DB);
    for (const path of [dbPath, `${dbPath}-wal`]) {
      if (existsSync(path)) expect(readFileSync(path).includes(Buffer.from(MARKER))).toBe(false);
    }
  });

  it('removes a receptionist from a home with no install memory file without creating one', async () => {
    const home = scratch('cardea-pant3070-empty-') as HomePath;
    const only = await seedReceptionist(home, 'only');
    const dbPath = join(home, INSTALL_DIR, INSTALL_MEMORY_DB);
    expect(existsSync(dbPath)).toBe(false);

    const result = await removeReceptionist(home, { slug: only.slug, via: 'cli', now: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.contactProposalsRemoved).toBe(0);
    expect(result.statement.erased.some((line) => line.includes('(0 erased)'))).toBe(true);
    expect(existsSync(dbPath)).toBe(false);
  });
});
