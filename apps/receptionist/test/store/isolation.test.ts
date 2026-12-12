import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { writeAudit } from '../../src/log/audit.js';
import { type ReceptionistStore, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

async function twoReceptionists(profiles: { brand: string; blurb: string }[]) {
  const home = makeHome();
  const registry = await openSystemStore(home);
  onCleanup(() => registry.close());
  const a = await addReceptionist(home, registry, 'alpha', profiles[0]);
  const b = await addReceptionist(home, registry, 'bravo', profiles[1]);
  const stores = new ReceptionistStores(home, registry);
  onCleanup(() => stores.closeAll());
  return { home, registry, a, b, storeA: await stores.get(a.slug), storeB: await stores.get(b.slug), stores };
}

async function writeRows(store: ReceptionistStore, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = randomUUID();
    await writeAudit(store, { id, kind: 'receptionist_ready', actor: 'system', receptionistId: store.receptionistId });
    ids.push(id);
  }
  return ids;
}

describe('receptionist isolation (B2.2, B2.3)', () => {
  it('A cannot read or write B by id', async () => {
    const profile = { brand: 'Example Studio', blurb: 'Design consulting.' };
    const { home, a, b, storeA, storeB, stores } = await twoReceptionists([profile, profile]);
    expect(storeA.receptionistId).toBe(a.id);
    expect(storeB.receptionistId).toBe(b.id);
    expect(await stores.get(a.slug)).toBe(storeA);

    const [bRow] = await writeRows(storeB, 1);
    const bBefore = await storeB.all('select * from audit_log order by at, id');

    expect(await storeA.get('select * from audit_log where id = ?', [bRow])).toBeUndefined();
    expect(await storeA.all('select * from audit_log where receptionist_id = ?', [b.id])).toEqual([]);
    expect(await storeA.run("update audit_log set kind = 'receptionist_blocked' where id = ?", [bRow])).toEqual({
      changes: 0,
    });
    expect(await storeA.run('delete from audit_log where id = ?', [bRow])).toEqual({ changes: 0 });
    expect(await storeA.run('delete from audit_log where receptionist_id = ?', [b.id])).toEqual({ changes: 0 });

    // No path from A's handle into B's file: ATTACH is refused.
    await expect(storeA.exec(`attach database '${receptionistDbPath(home, 'bravo')}' as other`)).rejects.toThrow(
      /not authorized/,
    );
    await expect(storeA.get('select * from other.audit_log')).rejects.toThrow();

    expect(await storeB.all('select * from audit_log order by at, id')).toEqual(bBefore);
    expect(await storeB.get('select id from audit_log where id = ?', [bRow])).toEqual({ id: bRow });
  });

  it('shared brand, separate records', async () => {
    const { registry, a, b, storeA, storeB } = await twoReceptionists([
      { brand: 'Example Studio', blurb: 'Design consulting.' },
      { brand: 'Example Studio', blurb: 'Personal calendar.' },
    ]);
    const aRows = await writeRows(storeA, 3);
    const bRows = await writeRows(storeB, 2);

    const seenByA = await storeA.all<{ id: string; receptionist_id: string }>(
      'select id, receptionist_id from audit_log',
    );
    const seenByB = await storeB.all<{ id: string; receptionist_id: string }>(
      'select id, receptionist_id from audit_log',
    );
    // Each also holds its own receptionist_created row.
    expect(seenByA).toHaveLength(4);
    expect(seenByB).toHaveLength(3);
    expect(seenByA.every((row) => row.receptionist_id === a.id)).toBe(true);
    expect(seenByB.every((row) => row.receptionist_id === b.id)).toBe(true);
    expect(seenByA.map((row) => row.id)).toEqual(expect.arrayContaining(aRows));
    expect(seenByA.map((row) => row.id)).not.toEqual(expect.arrayContaining([bRows[0]]));
    expect(seenByB.map((row) => row.id)).not.toEqual(expect.arrayContaining([aRows[0]]));

    expect(await storeA.all('select brand, blurb from profile')).toEqual([
      { brand: 'Example Studio', blurb: 'Design consulting.' },
    ]);
    expect(await storeB.all('select brand, blurb from profile')).toEqual([
      { brand: 'Example Studio', blurb: 'Personal calendar.' },
    ]);
    expect((await registry.listReceptionists()).map((row) => [row.slug, row.brand])).toEqual([
      ['alpha', 'Example Studio'],
      ['bravo', 'Example Studio'],
    ]);
  });
});
