// UI.8: migration 0005 adds the call events table to an existing receptionist file; a re-run
// changes nothing, and the calls already there survive.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { openSystemStore, type SystemStore } from '../../src/store/system-store.js';
import { callWithMessage } from '../calls-store/fixtures.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

/** The shipped migrations numbered below 0005: a receptionist file as it was before this story. */
const EARLIER = readdirSync(RECEPTIONIST_MIGRATIONS)
  .filter((f) => f.endsWith('.sql') && f < '0005')
  .sort();

function before0005(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-migrations-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of EARLIER) copyFileSync(join(RECEPTIONIST_MIGRATIONS, file), join(dir, file));
  return dir;
}

async function system(home: Parameters<typeof openSystemStore>[0]): Promise<SystemStore> {
  const store = await openSystemStore(home);
  onCleanup(() => store.close().catch(() => undefined));
  return store;
}

async function tables(store: Store): Promise<string[]> {
  return (
    await store.all<{ name: string }>(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
    )
  ).map((r) => r.name);
}

async function snapshot(store: Store): Promise<unknown> {
  const counts: Record<string, number> = {};
  for (const name of await tables(store)) {
    counts[name] = (await store.get<{ n: number }>(`select count(*) as n from "${name}"`))?.n ?? -1;
  }
  return {
    counts,
    schema: await store.all("select name, sql from sqlite_master where name not like 'sqlite_%' order by name"),
    migrations: await store.all('select version, name, applied_at from schema_migrations order by version'),
  };
}

describe('migration 0005 (UI.8)', () => {
  it('0005 upgrades a home and re-runs as a no-op', async () => {
    const home = makeHome();
    const registry = await system(home);
    const a = await addReceptionist(home, registry, 'studio', {}, { migrationsDir: before0005() });

    // A call recorded before 0005: it must survive the upgrade unchanged.
    const raw = await openStore(receptionistDbPath(home, 'studio'));
    expect(await tables(raw)).not.toContain('call_events');
    const old = Object.assign(raw, { receptionistId: a.id, slug: a.slug });
    // Recording off: today's writer queues no notes job (0048), whose table this old file does not have yet.
    const call = callWithMessage(1);
    await recordCall(old, { ...call, facts: { ...call.facts, recordingState: 'off' } });
    const callsBefore = await raw.all('select * from calls');
    await raw.close();

    const stores = new ReceptionistStores(home, registry);
    expect(await stores.loadAll()).toEqual({ ready: [a.slug], blocked: [] });
    const store = await stores.get(a.slug);
    expect(await tables(store)).toContain('call_events');
    const versions = await store.all<{ version: string }>('select version from schema_migrations order by version');
    expect(versions.map((v) => v.version)).toContain('0005');
    // 0006 (s1-recording-minimum) adds two columns to `calls`; a call written before it holds null in both.
    // 0009 (ui-recording-toggle) adds a third, 0011 (j3-meetings-store-policy-ops) two more, 0051 the audio lead.
    expect(await store.all('select * from calls')).toEqual(
      (callsBefore as Record<string, unknown>[]).map((row) => ({
        ...row,
        recording_mode: null,
        audio_recording_id: null,
        more_audio_recording_ids: null,
        meeting_id: null,
        leave_reason: null,
        caller_assurance: 'carrier_attested',
        audio_lead_ms: null,
        audio_end_ms: null,
        assistant: null,
        assistant_from: null,
        number_check: null,
        listed_name: null,
        missed: null,
        carrier_call_id: null,
        caller_number: null,
        number_withheld: null,
        line_id: null,
      })),
    );
    expect(await store.all('select * from call_events')).toEqual([]);
    const columns = await store.all<{ name: string; pk: number }>(
      "select name, pk from pragma_table_info('call_events')",
    );
    expect(columns).toEqual([
      { name: 'call_id', pk: 1 },
      { name: 'seq', pk: 2 },
      { name: 'at', pk: 0 },
      { name: 'type', pk: 0 },
      { name: 'data_json', pk: 0 },
      { name: 'untrusted_json', pk: 0 },
    ]);
    const first = await snapshot(store);

    expect(await migrate(store, RECEPTIONIST_MIGRATIONS)).toEqual({ applied: [] });
    await stores.closeAll();
    const again = new ReceptionistStores(home, registry);
    onCleanup(() => again.closeAll());
    expect(await again.loadAll()).toEqual({ ready: [a.slug], blocked: [] });
    expect(await snapshot(await again.get(a.slug))).toEqual(first);
  });
});
