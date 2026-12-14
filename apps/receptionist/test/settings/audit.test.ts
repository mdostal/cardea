import { describe, expect, it } from 'vitest';
import { writeAudit } from '../../src/log/audit.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug } from '../store/fixtures.js';
import { CLI, OS_USER, onCleanup, settingsHome } from './helpers.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One audit row as the helper reads it: every typed settings column. */
const row = (fields: Record<string, unknown>) => ({
  kind: 'settings_changed',
  actor: 'operator',
  from_value: null,
  to_value: null,
  surface: 'cli',
  os_user: OS_USER,
  confirmed_via: null,
  seeded: null,
  ...fields,
});

describe('R0.15 settings: audit (B5.4, B5.16)', () => {
  it('one typed row per change; no values', async () => {
    const h = await settingsHome();
    const changes = async () => (await h.audit('studio')).filter((r) => r.seeded === null);
    const canary = 'canary-value-0000000000000000';

    await h.run(['settings', 'set', 'studio', 'level', 'responding', '--yes']);
    await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true'], { confirm: async () => true });
    await h.run(['settings', 'set', 'studio', 'type', 'full']);
    await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other', '--yes']);
    // A rule block and adapter settings are setting values: the row names the key and holds none of them.
    const answers = { slug: slug('studio'), change: { never_say: [canary] } };
    expect(await h.service.setAnswerRules(h.home, answers, { ...CLI, confirmedVia: 'prompt' })).toMatchObject({
      ok: true,
    });
    // A refused change and a change to the value already stored write no row.
    await h.run(['settings', 'set', 'studio', 'level', 'nonsense']);
    await h.run(['settings', 'set', 'studio', 'level', 'responding', '--yes']);

    // Exactly one row per change: the key, from and to, and the actor (the surface plus the OS user).
    expect(await changes()).toEqual([
      row({ setting_key: 'level', from_value: 'basic', to_value: 'responding', confirmed_via: 'yes-flag' }),
      row({
        setting_key: 'response_rules.may_respond',
        from_value: 'false',
        to_value: 'true',
        confirmed_via: 'prompt',
      }),
      row({ setting_key: 'type', from_value: 'incoming-calls', to_value: 'full' }),
      row({
        kind: 'adapter_changed',
        setting_key: 'adapters.memory',
        from_value: 'memory.builtin',
        to_value: 'memory.other',
        confirmed_via: 'yes-flag',
      }),
      row({ setting_key: 'response_rules.answers', confirmed_via: 'prompt' }),
    ]);

    // Nothing in the whole audit table holds the value, in any column.
    const registry = await openSystemStore(h.home);
    onCleanup(() => registry.close());
    const stores = new ReceptionistStores(h.home, registry);
    onCleanup(() => stores.closeAll());
    const store = await stores.get(slug('studio'));
    const all = await store.all<Record<string, unknown>>('select * from audit_log');
    expect(JSON.stringify(all)).not.toContain(canary);
    for (const entry of all) expect(entry.id).toMatch(UUID);

    // The writer itself refuses a value for any key outside the closed list, a value outside a key's
    // closed set, and free text in any typed column, without echoing it.
    const base = { kind: 'settings_changed', actor: 'operator', receptionistId: store.receptionistId } as const;
    const refused = [
      { ...base, key: 'response_rules.screening', to: canary },
      { ...base, key: 'level', from: 'basic', to: canary },
      { ...base, key: `level ${canary}` },
      { ...base, key: 'level', osUser: `someone ${canary}` },
      { ...base, key: 'level', note: canary },
      { ...base, kind: 'adapter_changed', capability: 'memory', from: 'none', to: canary },
    ];
    for (const bad of refused) {
      const error = await writeAudit(store, bad as never).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/^audit row refused: /);
      expect((error as Error).message).not.toContain(canary);
    }
    expect(await store.all('select * from audit_log')).toEqual(all);
  });

  it('creation and seeded values are audited as seeded', async () => {
    const h = await settingsHome();
    await h.add('team', 'internal-call-centre');
    const seeded = (fields: Record<string, unknown>) =>
      row({ actor: 'system', surface: null, os_user: null, seeded: 1, ...fields });

    // One row per seeded group, each marked seeded, written by the system from the type preset.
    expect(await h.audit('studio')).toEqual([
      seeded({ setting_key: 'type', to_value: 'incoming-calls' }),
      seeded({ setting_key: 'level', to_value: 'basic' }),
      seeded({ setting_key: 'response_rules.may_respond', to_value: 'false' }),
      seeded({ setting_key: 'recording' }),
      seeded({ setting_key: 'safety' }),
      seeded({
        kind: 'adapter_changed',
        setting_key: 'adapters.memory',
        from_value: 'none',
        to_value: 'memory.builtin',
      }),
    ]);
    // A type that seeds no adapter writes no adapter row.
    expect(await h.audit('team')).toEqual([
      seeded({ setting_key: 'type', to_value: 'internal-call-centre' }),
      seeded({ setting_key: 'level', to_value: 'responding' }),
      seeded({ setting_key: 'response_rules.may_respond', to_value: 'false' }),
      seeded({ setting_key: 'recording' }),
      seeded({ setting_key: 'safety' }),
    ]);

    // The creation itself is audited beside them, in the receptionist's file and in the registry.
    const registry = await openSystemStore(h.home);
    onCleanup(() => registry.close());
    const stores = new ReceptionistStores(h.home, registry);
    onCleanup(() => stores.closeAll());
    for (const name of ['studio', 'team']) {
      const store = await stores.get(slug(name));
      expect(await store.all("select kind, actor from audit_log where kind = 'receptionist_created'")).toEqual([
        { kind: 'receptionist_created', actor: 'operator' },
      ]);
    }
    expect((await registry.listSystemAudit()).map((entry) => entry.kind)).toEqual([
      'receptionist_created',
      'receptionist_created',
    ]);

    // A later change is not marked seeded.
    await h.run(['settings', 'set', 'studio', 'type', 'full']);
    expect((await h.audit('studio')).at(-1)).toEqual(
      row({ setting_key: 'type', from_value: 'incoming-calls', to_value: 'full' }),
    );
  });
});
