import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { removeReceptionist } from '../../src/lifecycle/remove.js';
import { RECEPTIONIST_APPLICATION_ID, RECEPTIONIST_DB } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeScratchTracker, seedReceptionist } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

describe('receptionist.remove drain (M5.81)', () => {
  it('removing state drains live sessions', async () => {
    const home = scratch('cardea-m581-home-') as HomePath;
    const { slug, dir } = await seedReceptionist(home, 'alpha');

    const events: string[] = [];
    let dirExistedDuringDrain = false;
    let stateDuringDrain: string | undefined;

    const result = await removeReceptionist(home, {
      slug,
      via: 'cli',
      drainSeconds: 1,
      hooks: {
        async onAfterMarkRemoving() {
          events.push('marked_removing');
          const sys = await openSystemStore(home);
          try {
            stateDuringDrain = (await sys.getReceptionist(slug))?.state;
          } finally {
            await sys.close();
          }
        },
        async drainSessions({ timeoutMs, forceNow }) {
          events.push('drain_start');
          expect(forceNow).toBe(false);
          expect(timeoutMs).toBe(1000);
          // Files must NOT be deleted until live sessions finish draining.
          dirExistedDuringDrain = existsSync(dir);
          // Simulate a live session finishing during the drain window.
          await new Promise((r) => setTimeout(r, 20));
          events.push('drain_done');
          return undefined;
        },
        async onBeforeDeleteDir() {
          events.push('delete_dir');
        },
      },
    });

    expect(result.ok).toBe(true);
    expect(stateDuringDrain).toBe('removing');
    expect(dirExistedDuringDrain).toBe(true);
    expect(events).toEqual(['marked_removing', 'drain_start', 'drain_done', 'delete_dir']);
    expect(existsSync(dir)).toBe(false);
  });

  it('reports the live sessions that were ended without a record (PANT-2407)', async () => {
    const home = scratch('cardea-pant2407-home-') as HomePath;
    const { slug, dir } = await seedReceptionist(home, 'alpha');

    const result = await removeReceptionist(home, {
      slug,
      via: 'cli',
      now: true,
      hooks: {
        async drainSessions() {
          return { sessions: ['session-never-written'] };
        },
      },
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.callsNotKept).toEqual(['session-never-written']);
    expect(existsSync(dir)).toBe(false);
  });

  it('counts a call that ended during the drain before anything named it', async () => {
    const home = scratch('cardea-removal-count-home-') as HomePath;
    const { slug, dir } = await seedReceptionist(home, 'alpha', { calls: 1 });

    const result = await removeReceptionist(home, {
      slug,
      via: 'cli',
      hooks: {
        async drainSessions() {
          const store = await openStore(join(dir, RECEPTIONIST_DB), { applicationId: RECEPTIONIST_APPLICATION_ID });
          try {
            // The caller hung up as the removal began: the record is written, and the service never listed the call.
            const columns = (await store.all<{ name: string }>('pragma table_info(calls)')).map((c) => c.name);
            const rest = columns.filter((name) => name !== 'id').join(', ');
            await store.run(`insert into calls (id, ${rest}) select 'call-late', ${rest} from calls`);
          } finally {
            await store.close();
          }
          return { sessions: [] };
        },
      },
    });

    expect(result).toMatchObject({ ok: true, counts: { calls: 2 }, callsNotKept: [] });
  });
});
