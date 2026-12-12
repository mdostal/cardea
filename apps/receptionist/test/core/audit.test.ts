import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { writeAudit, writeSystemAudit } from '../../src/log/audit.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

async function setup() {
  const home = makeHome();
  const registry = await openSystemStore(home);
  onCleanup(() => registry.close());
  const a = await addReceptionist(home, registry, 'alpha');
  const stores = new ReceptionistStores(home, registry);
  onCleanup(() => stores.closeAll());
  return { home, registry, a, store: await stores.get(a.slug), stores };
}

describe('audit (B2.5)', () => {
  it('typed rows only; creation in both audits', async () => {
    const { registry, a, store } = await setup();

    const columns = async (table: string) =>
      (await store.all<{ name: string; type: string }>(`pragma table_info(${table})`)).map((c) => [c.name, c.type]);
    expect(await columns('audit_log')).toEqual([
      ['id', 'TEXT'],
      ['kind', 'TEXT'],
      ['actor', 'TEXT'],
      ['at', 'TEXT'],
      ['receptionist_id', 'TEXT'],
      ['subject_id', 'TEXT'],
      ['outcome_kind', 'TEXT'],
      ['runtime_id', 'TEXT'],
      ['model_id', 'TEXT'],
    ]);

    const rows = await store.all<Record<string, string>>('select * from audit_log');
    expect(rows).toEqual([
      {
        id: expect.stringMatching(UUID),
        kind: 'receptionist_created',
        actor: 'operator',
        at: expect.stringMatching(ISO),
        receptionist_id: a.id,
        subject_id: null,
        outcome_kind: null,
        runtime_id: null,
        model_id: null,
      },
    ]);

    const system = await registry.listSystemAudit();
    expect(system).toEqual([
      { id: expect.stringMatching(UUID), kind: 'receptionist_created', at: rows[0]?.at, receptionistId: a.id },
    ]);
    expect(system[0]?.id).not.toBe(rows[0]?.id);
  });

  it('refuses any field that is not a typed column, without echoing it', async () => {
    const { a, store } = await setup();
    const secret = 'canary-value-0000000000000000';
    const bad: unknown[] = [
      { kind: 'receptionist_created', actor: 'operator', receptionistId: a.id, body: 'hello' },
      { kind: 'receptionist_created', actor: 'operator', receptionistId: a.id, note: secret },
      { kind: 'receptionist_created', actor: 'operator', receptionistId: Secret.of(secret) },
      { kind: 'receptionist_created', actor: 'operator', receptionistId: secret },
      { kind: 'caller_said', actor: 'operator', receptionistId: a.id },
      { kind: 'receptionist_created', actor: 'Alice Example', receptionistId: a.id },
    ];
    for (const row of bad) {
      const error = await writeAudit(store, row as never).catch((e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(secret);
      expect((error as Error).message).not.toContain('hello');
    }
    await expect(writeSystemAudit(store, { kind: 'receptionist_created', body: 'x' } as never)).rejects.toThrow(
      /refused/,
    );
    expect(await store.all('select kind from audit_log')).toEqual([{ kind: 'receptionist_created' }]);
  });

  it('a failed registry insert writes no system_audit row', async () => {
    const { registry, store } = await setup();
    const before = await registry.listSystemAudit();
    // Re-registering the same slug violates the unique slug: the registry transaction rolls back whole.
    await expect(
      registry.registerReceptionist(store, {
        id: crypto.randomUUID(),
        slug: store.slug,
        brand: 'Example Studio',
        blurb: 'Design consulting.',
        actor: 'operator',
      }),
    ).rejects.toThrow(/UNIQUE/);
    expect(await registry.listSystemAudit()).toEqual(before);
    expect((await registry.listReceptionists()).length).toBe(1);
  });

  it('a state change is audited', async () => {
    const { registry, a } = await setup();
    await registry.setReceptionistState(a.id, 'blocked', 'migration_failed: 0002_x.sql');
    await registry.setReceptionistState(a.id, 'blocked', 'migration_failed: 0002_x.sql');
    await registry.setReceptionistState(a.id, 'ready', null);
    expect((await registry.listSystemAudit()).map((e) => [e.kind, e.receptionistId])).toEqual([
      ['receptionist_created', a.id],
      ['receptionist_blocked', a.id],
      ['receptionist_ready', a.id],
    ]);
  });
});
