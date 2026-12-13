import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { removeReceptionist } from '../../src/lifecycle/remove.js';
import { RECEPTIONIST_REMOVED } from '../../src/log/audit.js';
import { openReceptionistStore } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeScratchTracker, mustSlug, seedReceptionist } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

describe('receptionist.remove (M5.80)', () => {
  it('remove one, the other is untouched', async () => {
    const home = scratch('cardea-m580-home-') as HomePath;
    const first = await seedReceptionist(home, 'first', {
      calls: 2,
      messages: 1,
      routeId: 'route-first-1',
    });
    const second = await seedReceptionist(home, 'second', {
      calls: 1,
      messages: 1,
      routeId: 'route-second-1',
    });

    // Open a live conversation handle on the second receptionist BEFORE removing the first.
    const sysBefore = await openSystemStore(home);
    const secondStore = await openReceptionistStore(home, second.slug, sysBefore);
    await secondStore.run(
      `insert into messages (id, call_id, contact_id, caller_name, summary, summary_provenance, created_at)
       values (?, ?, ?, ?, ?, 'summary', ?)`,
      ['msg-before', null, 'contact-2', 'Caller Two', 'Started before removal', new Date().toISOString()],
    );

    // Remove the first receptionist.
    const result = await removeReceptionist(home, { slug: first.slug, via: 'cli', now: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.counts.calls).toBe(2);
    expect(result.counts.messages).toBe(1);
    expect(result.routeBindingsRemoved).toBe(1);

    // First directory is gone; second directory is untouched.
    expect(existsSync(first.dir)).toBe(false);
    expect(existsSync(second.dir)).toBe(true);

    // Continue writing on the second receptionist AFTER removal.
    await secondStore.run(
      `insert into messages (id, call_id, contact_id, caller_name, summary, summary_provenance, created_at)
       values (?, ?, ?, ?, ?, 'summary', ?)`,
      ['msg-after', null, 'contact-2', 'Caller Two', 'Continued after removal', new Date().toISOString()],
    );
    const secondMsgs = await secondStore.get<{ n: number }>('select count(*) as n from messages');
    expect(secondMsgs?.n).toBe(3);
    await secondStore.close();
    await sysBefore.close();

    // Verify registry state: first row gone, route unknown, tombstone written, second row intact.
    const sysAfter = await openSystemStore(home);
    try {
      expect(await sysAfter.getReceptionist(mustSlug('first'))).toBeUndefined();
      expect(await sysAfter.getReceptionist(mustSlug('second'))).toBeDefined();
      expect(await sysAfter.findRouteBinding('route-first-1')).toBeUndefined();
      expect(await sysAfter.findRouteBinding('route-second-1')).toBeDefined();

      const audit = await sysAfter.listSystemAudit();
      const tombstone = audit.find((e) => e.kind === RECEPTIONIST_REMOVED && e.receptionistSlug === 'first');
      expect(tombstone).toBeDefined();
      expect(tombstone?.removedCounts?.calls).toBe(2);
      expect(tombstone?.removedCounts?.messages).toBe(1);
    } finally {
      await sysAfter.close();
    }
  });
});
