// J3.28: migration 0011 adds the meeting tables and two columns to `calls`, changes nothing that was
// there, and does nothing the second time.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { callWithMessage } from '../calls-store/fixtures.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from './fixtures.js';

/** The shipped migrations numbered below `next`: a receptionist file as it was before that one. */
function shippedBefore(next: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-migrations-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of readdirSync(RECEPTIONIST_MIGRATIONS).filter((f) => f.endsWith('.sql') && f < next)) {
    copyFileSync(join(RECEPTIONIST_MIGRATIONS, file), join(dir, file));
  }
  return dir;
}

describe('migration 0011 (J3.28)', () => {
  it('migration is additive and repeatable', async () => {
    const home = makeHome();
    const registry = await openSystemStore(home);
    onCleanup(() => registry.close());
    const a = await addReceptionist(home, registry, 'studio', {}, { migrationsDir: shippedBefore('0011') });

    const raw = await openStore(receptionistDbPath(home, 'studio'));
    const tables = async () =>
      (
        await raw.all<{ name: string }>("select name from sqlite_master where type = 'table' and name like 'meeting%'")
      ).map((row) => row.name);
    expect(await tables()).toEqual([]);
    // Recording off: today's writer queues no notes job (0048), whose table this old file does not have yet.
    const first = callWithMessage(1);
    await recordCall(Object.assign(raw, { receptionistId: a.id, slug: a.slug }), {
      ...first,
      facts: { ...first.facts, recordingState: 'off' },
    });
    const calls = await raw.all<Record<string, unknown>>('select * from calls');
    const messages = await raw.all('select * from messages');
    expect([calls.length, messages.length]).toEqual([1, 1]);
    await raw.close();

    const stores = new ReceptionistStores(home, registry);
    onCleanup(() => stores.closeAll());
    expect(await stores.loadAll()).toEqual({ ready: [a.slug], blocked: [] });
    const store = await stores.get(a.slug);
    const meetingTables = await store.all<{ name: string }>(
      "select name from sqlite_master where type = 'table' and name like 'meeting%' order by name",
    );
    expect(meetingTables.map((row) => row.name)).toEqual([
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
    ]);
    expect(await store.all('select * from calls')).toEqual(
      calls.map((row) => ({
        ...row,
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
    expect(await store.all('select * from messages')).toEqual(messages);

    const schema = () => store.all("select name, sql from sqlite_master where name not like 'sqlite_%' order by name");
    const before = await schema();
    expect(await migrate(store, RECEPTIONIST_MIGRATIONS)).toEqual({ applied: [] });
    expect(await schema()).toEqual(before);
    // The new columns hold what a call held in a meeting says about it.
    const next = callWithMessage(2);
    const meeting = { id: '5f0c5f0e-0000-4000-8000-000000000001', leaveReason: 'outcome' as const };
    await recordCall(store, { ...next, facts: { ...next.facts, meeting } });
    expect(await store.get('select meeting_id, leave_reason from calls where id = ?', [next.callId])).toEqual({
      meeting_id: meeting.id,
      leave_reason: 'outcome',
    });
  });
});

describe('migrations 0089 and 0090, together (PANT-4256, PANT-4301)', () => {
  it('a home on the version before both goes through both and keeps what it holds', async () => {
    const home = makeHome();
    const registry = await openSystemStore(home);
    onCleanup(() => registry.close());
    const a = await addReceptionist(home, registry, 'studio', {}, { migrationsDir: shippedBefore('0089') });
    const raw = await openStore(receptionistDbPath(home, 'studio'));
    const call = callWithMessage(1);
    await recordCall(Object.assign(raw, { receptionistId: a.id, slug: a.slug }), call);
    await raw.run("insert into call_gaps (call_id, idx, from_ms, to_ms, why) values (?, 0, 10, 20, 'restart')", [
      call.callId,
    ]);
    await raw.close();

    const stores = new ReceptionistStores(home, registry);
    onCleanup(() => stores.closeAll());
    expect(await stores.loadAll()).toEqual({ ready: [a.slug], blocked: [] });
    const store = await stores.get(a.slug);
    expect(await store.all('select * from call_gaps')).toEqual([
      { call_id: call.callId, idx: 0, from_ms: 10, to_ms: 20, why: 'restart' },
    ]);
    for (const table of ['meeting_phone', 'meeting_phone_calls', 'meeting_stance', 'calendar_stance'])
      expect(await store.all(`select * from ${table}`), table).toEqual([]);
    expect(await store.all('select listened from meeting_runs')).toEqual([]);
    expect(await store.all('pragma foreign_key_check')).toEqual([]);
    expect(await migrate(store, RECEPTIONIST_MIGRATIONS)).toEqual({ applied: [] });
  });
});

it('an install that has 0098 already takes 0095 to 0097 and 0103 to 0105 after it, and has the same schema', async () => {
  const late = mkdtempSync(join(tmpdir(), 'cardea-migrations-'));
  onCleanup(() => rmSync(late, { recursive: true, force: true }));
  for (const file of readdirSync(RECEPTIONIST_MIGRATIONS))
    if (file.endsWith('.sql') && !/^(?:009[567]|010[345])_/.test(file))
      copyFileSync(join(RECEPTIONIST_MIGRATIONS, file), join(late, file));
  const schema = async (first?: string) => {
    const store = await openStore(join(late, first === undefined ? 'a.db' : 'b.db'));
    onCleanup(() => store.close());
    if (first !== undefined) await migrate(store, first);
    await migrate(store, RECEPTIONIST_MIGRATIONS);
    return store.all('select type, name, sql from sqlite_master order by type, name');
  };
  expect(await schema(late)).toEqual(await schema());
});
