// The first forward migrations on existing files (B5.9, B5.14): a home made by an earlier build is
// upgraded in place and a second start changes nothing. The receptionist migration is numbered 0003
// because 0002 (the adapter_selected audit columns) shipped first; the registry migration is 0002.
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { createSettingsServices, readSettings } from '../../src/settings/service.js';
import { RECEPTIONIST_MIGRATIONS, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath, slug } from './fixtures.js';

/** A copy of a shipped migrations directory holding only the files up to and including `last`. */
function migrationsUpTo(shipped: string, last: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-migrations-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(shipped, dir, { recursive: true });
  for (const name of readdirSync(dir)) if (name > last) rmSync(join(dir, name));
  return dir;
}

async function tables(store: Store): Promise<string[]> {
  return (
    await store.all<{ name: string }>(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
    )
  ).map((row) => row.name);
}

/** Everything in a file: every row of every table, and the migrations applied. */
async function contents(path: string): Promise<unknown> {
  const store = await openStore(path);
  try {
    const out: Record<string, unknown> = {};
    for (const name of await tables(store)) {
      try {
        out[name] = await store.all(`select * from "${name}" order by rowid`);
      } catch {
        out[name] = await store.all(`select * from "${name}"`);
      }
    }
    return out;
  } finally {
    await store.close();
  }
}

const versions = async (store: Store) =>
  (await store.all<{ version: string }>('select version from schema_migrations order by version')).map(
    (r) => r.version,
  );

describe('R0.4 forward migrations on an existing home', () => {
  it('upgrades an F2 home', async () => {
    // A home as the F2 build made it: the first registry and receptionist migrations only.
    const f2Registry = migrationsUpTo(REGISTRY_MIGRATIONS, '0001_registry.sql');
    const f2Receptionist = migrationsUpTo(RECEPTIONIST_MIGRATIONS, '0001_core.sql');
    const home = makeHome();
    const old = await openSystemStore(home, { migrationsDir: f2Registry });
    const a = await addReceptionist(
      home,
      old,
      'studio',
      { brand: 'Example Studio' },
      { migrationsDir: f2Receptionist },
    );
    const b = await addReceptionist(home, old, 'personal', {}, { migrationsDir: f2Receptionist });
    await old.close();
    const before = (await contents(receptionistDbPath(home, 'studio'))) as Record<string, Record<string, unknown>[]>;
    expect(Object.keys(before).sort()).toEqual(['audit_log', 'meta', 'profile', 'schema_migrations']);

    // F5 starts: every receptionist opens and is migrated in place.
    const registry = await openSystemStore(home);
    const stores = new ReceptionistStores(home, registry);
    const loaded = await stores.loadAll();
    // Two made in the same millisecond come back in either order.
    expect({ ...loaded, ready: [...loaded.ready].sort() }).toEqual({ ready: [a.slug, b.slug].sort(), blocked: [] });
    const store = await stores.get(a.slug);
    expect(await versions(store)).toEqual([
      '0001',
      '0002',
      '0003',
      '0004',
      '0005',
      '0006',
      '0007',
      '0008',
      '0009',
      '0010',
      '0011',
      '0012',
      '0013',
      '0014',
      '0015',
      '0016',
      '0017',
      '0018',
      '0019',
      '0020',
      '0021',
      '0022',
      '0023',
      '0024',
      '0025',
      '0026',
      '0027',
      '0028',
      '0029',
      '0030',
      '0031',
      '0032',
      '0033',
      '0034',
      '0035',
      '0036',
      '0037',
      '0038',
      '0039',
      '0040',
      '0041',
      '0042',
      '0043',
      '0044',
      '0045',
      '0046',
      '0047',
      '0048',
      '0049',
      '0050',
      '0051',
      '0052',
      '0053',
      '0054',
      '0055',
      '0056',
      '0057',
      '0058',
      '0059',
      '0060',
      '0061',
      '0062',
      '0063',
      '0064',
      '0065',
      '0066',
      '0067',
      '0068',
      '0069',
      '0070',
      '0071',
      '0072',
      '0073',
      '0074',
      '0075',
      '0076',
      '0077',
      '0078',
      '0079',
      '0080',
      '0081',
      '0082',
      '0083',
      '0084',
      '0085',
      '0089',
      '0090',
      '0091',
      '0092',
      '0093',
      '0094',
      '0095',
      '0096',
      '0097',
      '0098',
      '0103',
      '0104',
      '0105',
      '0106',
      '0107',
    ]);
    expect(await tables(store)).toEqual([
      'a2a_peers',
      'adapter_kv',
      'address_stamp',
      'address_ties',
      'assistant_picks',
      'audit_log',
      'booking_requests',
      'calendar_stance',
      'call_action_items',
      'call_comparisons',
      'call_events',
      'call_gaps',
      'call_labels',
      'call_notes',
      'call_parts',
      'call_research',
      'call_reviews',
      'call_scores',
      'call_turns',
      'call_usage',
      'calls',
      'card_updates',
      'contact_links',
      'conversation_index',
      'conversation_vectors',
      'daily_notices',
      'daily_routes',
      'dispatch_items',
      'dispatch_outcomes',
      'dispatch_webhook',
      'dispatches',
      'dm_receipts',
      'existing_numbers',
      'find_fts',
      'find_fts_config',
      'find_fts_data',
      'find_fts_docsize',
      'find_fts_idx',
      'find_lines',
      'find_queue',
      'find_state',
      'greeting_picks',
      'held_replies',
      'improve_proposals',
      'improve_versions',
      'inbound_threads',
      'intake_interviews',
      'kg_edges',
      'kg_fts',
      'kg_fts_config',
      'kg_fts_content',
      'kg_fts_data',
      'kg_fts_docsize',
      'kg_fts_idx',
      'kg_node_keys',
      'kg_nodes',
      'kg_public',
      'kg_public_fts',
      'kg_public_fts_config',
      'kg_public_fts_content',
      'kg_public_fts_data',
      'kg_public_fts_docsize',
      'kg_public_fts_idx',
      'knowledge_facts',
      'knowledge_looks',
      'knowledge_pages',
      'knowledge_reads',
      'mail_looks',
      'mail_seen',
      'meeting_assistants',
      'meeting_capture_segments',
      'meeting_captures',
      'meeting_chat',
      'meeting_companion',
      'meeting_companion_series',
      'meeting_contacts',
      'meeting_cover',
      'meeting_cover_say',
      'meeting_fallbacks',
      'meeting_followups',
      'meeting_intro',
      'meeting_live',
      'meeting_live_lines',
      'meeting_networking',
      'meeting_notes_for',
      'meeting_objections',
      'meeting_phone',
      'meeting_phone_calls',
      'meeting_research',
      'meeting_rooms',
      'meeting_runs',
      'meeting_sent_for',
      'meeting_stance',
      'meeting_states',
      'meeting_targets',
      'meeting_transcript_found',
      'meeting_transcripts',
      'meeting_way_tries',
      'meetings',
      'memory_conversations',
      'memory_conversations_fts',
      'memory_conversations_fts_config',
      'memory_conversations_fts_content',
      'memory_conversations_fts_data',
      'memory_conversations_fts_docsize',
      'memory_conversations_fts_idx',
      'message_record',
      'messages',
      'meta',
      'note_deliveries',
      'old_contact_ids',
      'outreach_marks',
      'outreach_skips',
      'pairing_attempts',
      'pairing_codes',
      'profile',
      'quarantine',
      'reply_trust',
      'schema_migrations',
      'screen_notes',
      'settings',
      'thread_heard',
      'thread_owners',
      'value_kind_tries',
      'value_ratings',
    ]);
    // The adapter_kv table has exactly the shape the memory story builds on.
    expect(await store.get("select sql from sqlite_master where name = 'adapter_kv'")).toEqual({
      sql: 'CREATE TABLE adapter_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    });
    expect(await store.all('select key, value from meta order by key')).toEqual([
      { key: 'instance_id', value: registry.instanceId },
      { key: 'receptionist_id', value: a.id },
      { key: 'settings_revision', value: '0' },
    ]);
    // What the receptionist held is still there: its profile and its audit rows, with the new columns empty.
    expect(await store.all('select * from profile')).toEqual(before.profile);
    expect(await store.all('select id, kind, actor, at, receptionist_id from audit_log')).toEqual(before.audit_log);
    expect(await store.all('select * from settings')).toEqual([]);
    expect(await store.all('select * from adapter_kv')).toEqual([]);
    // It has no stored settings yet, so it reads as the default type at revision 0.
    expect(await readSettings(store)).toMatchObject({
      stored: false,
      revision: 0,
      document: { type: 'incoming-calls', level: 'basic', response_rules: { may_respond: false } },
    });
    await stores.closeAll();
    await registry.close();

    // A re-run changes nothing, in any file.
    const paths = [join(home, INSTANCE_DB), receptionistDbPath(home, 'studio'), receptionistDbPath(home, 'personal')];
    const upgraded = await Promise.all(paths.map(contents));
    const again = await openSystemStore(home);
    expect(again.applied).toEqual([]);
    const reloaded = new ReceptionistStores(home, again);
    expect(await reloaded.loadAll()).toEqual({ ready: [a.slug, b.slug], blocked: [] });
    await reloaded.closeAll();
    await again.close();
    expect(await Promise.all(paths.map(contents))).toEqual(upgraded);

    // The first change on the upgraded receptionist seeds its defaults (audited as seeded), then applies.
    const service = createSettingsServices({ registry: createAdapterMechanism({ env: {} }).registry });
    const shown = await service.showSettings(home, slug('studio'));
    expect(shown).toMatchObject({ ok: true, revision: 0 });
    const changed = await service.setSetting(
      home,
      { slug: slug('studio'), key: 'type', value: 'full' },
      { actor: 'operator', via: 'cli' },
    );
    expect(changed).toMatchObject({ ok: true, changed: true, revision: 2 });
    const after = (await contents(receptionistDbPath(home, 'studio'))) as Record<string, Record<string, unknown>[]>;
    expect(after.audit_log?.map((row) => [row.kind, row.seeded])).toEqual([
      ['receptionist_created', null],
      ...Array.from({ length: 5 }, () => ['settings_changed', 1]),
      ['adapter_changed', 1],
      ['settings_changed', null],
    ]);
    // The neighbour was not touched.
    expect(await contents(receptionistDbPath(home, 'personal'))).toEqual(upgraded[2]);
  });

  it('registry 0002 upgrades an F3a home', async () => {
    // A home as the F3a build left it: the registry on its first migration, with receptionists and audit rows.
    const f3aRegistry = migrationsUpTo(REGISTRY_MIGRATIONS, '0001_registry.sql');
    const home = makeHome();
    const old = await openSystemStore(home, { migrationsDir: f3aRegistry });
    expect(old.applied).toEqual(['0001_registry.sql']);
    const a = await addReceptionist(home, old, 'studio');
    const b = await addReceptionist(home, old, 'personal');
    await old.setReceptionistState(b.id, 'blocked', 'migration_failed: 0002_x.sql');
    const receptionists = await old.listReceptionists();
    const { instanceId } = old;
    await old.close();
    const before = (await contents(join(home, INSTANCE_DB))) as Record<string, unknown>;
    expect(Object.keys(before).sort()).toEqual(['meta', 'receptionists', 'schema_migrations', 'system_audit']);

    // F5 opens it: the registry is upgraded in place and everything it held is still there.
    const registry = await openSystemStore(home);
    // This build's later registry migrations run in the same open (0004 route bindings, 0005 approvals).
    expect(registry.applied).toEqual([
      '0002_install_settings.sql',
      '0003_audit_via.sql',
      '0004_route_bindings.sql',
      '0005_approvals.sql',
      '0006_removing_state.sql',
      '0007_install_knowledge.sql',
      '0008_approval_secrets.sql',
      '0009_desk_rules.sql',
      '0010_desk_intake.sql',
      '0011_assistants.sql',
      '0012_assistant_presence.sql',
      '0013_line_assistants.sql',
      '0014_desk_screening.sql',
      '0015_role_mix.sql',
      '0016_desk_mail_calls.sql',
      '0017_character_library.sql',
      '0020_setup_chats.sql',
      '0021_daily_brief.sql',
      '0022_assistant_faces.sql',
      '0023_value_policy.sql',
      '0024_value_feedback.sql',
      '0025_value_suggestions.sql',
      '0026_value_autonomy.sql',
      '0027_share.sql',
      '0028_share_export.sql',
      '0029_approvals_wait.sql',
      '0030_receptionist_names.sql',
      '0031_phone_lines.sql',
      '0032_name_lookup.sql',
      '0033_operator_call.sql',
      '0034_assistant_greetings.sql',
      '0035_missed_calls.sql',
      '0036_line_id.sql',
      '0037_name_lookup_changed.sql',
      '0038_meeting_note_claims.sql',
      '0039_notes_to.sql',
      '0043_outgoing.sql',
      '0044_meeting_ways_live.sql',
    ]);
    expect(registry.instanceId).toBe(instanceId);
    expect(await registry.listReceptionists()).toEqual(receptionists);
    expect(receptionists.map((row) => [row.id, row.state])).toEqual([
      [a.id, 'ready'],
      [b.id, 'blocked'],
    ]);
    expect(
      (await registry.listSystemAudit()).map(({ id, kind, at, receptionistId }) => ({
        id,
        kind,
        at,
        receptionist_id: receptionistId,
      })),
    ).toEqual(before.system_audit);
    expect(before.system_audit).toHaveLength(3);
    expect(await registry.installSettings()).toEqual({});
    await registry.close();
    const upgraded = (await contents(join(home, INSTANCE_DB))) as Record<string, unknown[]>;
    expect(Object.keys(upgraded).sort()).toEqual([
      'approval_secrets',
      'approvals',
      'assistant_faces',
      'assistant_greetings',
      'assistants',
      'daily_brief_config',
      'daily_brief_days',
      'daily_brief_requests',
      'desk_connections',
      'desk_cursors',
      'desk_item_events',
      'desk_items',
      'desk_rule_revisions',
      'install_knowledge',
      'install_settings',
      'line_assistants',
      'meeting_note_claims',
      'meeting_way_rooms',
      'meeting_ways_live',
      'meta',
      'notes_to_config',
      'operator_calls',
      'operator_phone',
      'operator_update',
      'outgoing_send_people',
      'outgoing_sends',
      'phone_lines',
      'receptionists',
      'role_assistants',
      'route_bindings',
      'schema_migrations',
      'setup_chats',
      'share_audit',
      'share_config',
      'shares',
      'system_audit',
      'value_autonomy',
      'value_feedback',
      'value_outcomes',
      'value_policy_revisions',
      'value_suggestions',
    ]);
    // Registry 0030 adds the operator's own name and the job, both empty for a receptionist made before it.
    expect(upgraded.receptionists).toEqual(
      (before.receptionists as unknown[]).map((row) => ({ ...(row as object), operator_name: null, job: null })),
    );
    // An install that had receptionists keeps 3D faces: the first assistants read seeds them (PANT-3429).
    expect(upgraded.meta).toEqual(
      expect.arrayContaining([...(before.meta as unknown[]), { key: 'assistant_faces_seed', value: 'pending' }]),
    );
    expect(upgraded.meta).toHaveLength((before.meta as unknown[]).length + 1);

    // A re-run applies nothing and changes nothing.
    const again = await openSystemStore(home);
    expect(again.applied).toEqual([]);
    await again.close();
    expect(await contents(join(home, INSTANCE_DB))).toEqual(upgraded);

    // The upgraded registry takes the install-level setting.
    const service = createSettingsServices({ registry: createAdapterMechanism({ env: {} }).registry });
    expect(
      await service.setInstallSetting(
        home,
        { key: 'public_base_url', value: 'https://cardea.example.com' },
        { actor: 'operator', via: 'cli' },
      ),
    ).toEqual({ ok: true, setting: 'public_base_url', changed: true });
    expect(await service.showInstallSettings(home)).toEqual({
      ok: true,
      public_base_url: 'https://cardea.example.com',
      knowledge_levels: expect.arrayContaining([expect.objectContaining({ id: 'public', kind: 'sayable' })]),
      approvals_wait_minutes: 1440,
    });
  });
});
