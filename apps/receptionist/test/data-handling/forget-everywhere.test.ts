// s46-gate (PANT-4339): after "forget this person" no table of the install names them, in any receptionist: not their
// address, not an id of theirs, not a word they wrote or we wrote to them. A new table has to be put on one of the two
// lists below, so that somebody asks the question for it.

import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { deskThreadKey } from '../../src/desk/thread-key.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { addressIds, recordHeard, recordLeft, recordTie, threadKey } from '../../src/outgoing/record.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { bytesUnder, call, interactions, NAME, OTHER_PHONE, PHONE, person, type Rig, rig } from './support.js';

const EMAIL = 'jordan@example.com';
const OTHER_EMAIL = 'robin@example.org';
const WORD = 'zirconquartz';
const DM = 'D0JORDAN7';
const MAIL = 'mail-thread-j1';
const AT = '2026-12-20T10:00:00.000Z';

type Value = string | number | null;
const insert = (db: Pick<ReceptionistStore, 'run'>, table: string, row: Record<string, Value>) =>
  db.run(
    `insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row)
      .map(() => '?')
      .join(', ')})`,
    Object.values(row),
  );

/** Everything a receptionist keeps of messages with one person. `of` keeps the ids of two people apart. */
async function messages(
  store: ReceptionistStore,
  salt: string,
  of: { email: string; dm: string; mail: string; word: string; name: string; n: string },
) {
  const [contact] = addressIds(salt, { email: of.email }) as [string];
  const reply = (id: string, state: string, more: Record<string, Value>) =>
    insert(store, 'held_replies', {
      id: `rpl_${of.n}${id}`,
      session_id: `text-${of.n}${id}`,
      channel_id: 'channel.slack',
      thread_id: of.dm,
      thread_kind: 'dm',
      in_reply_to: `${of.dm}-1`,
      contact_id: contact,
      draft_text: `Draft ${of.word}`,
      edited_text: `Edited ${of.word}`,
      state,
      created_at: AT,
      updated_at: AT,
      expires_at: '2999-01-01T00:00:00.000Z',
      ...more,
    });
  await reply('1', 'held', {});
  await reply('2', 'held', { channel_id: 'channel.gmail', thread_id: of.mail, in_reply_to: null });
  await reply('3', 'sent', { sent_text: `Sent ${of.word}`, sent_at: AT });
  for (const [channel, thread] of [
    ['channel.slack', of.dm],
    ['channel.gmail', of.mail],
  ] as const) {
    const line = { contactId: contact, channelId: channel, threadId: thread, at: AT, words: `Said ${of.word}` };
    await recordHeard(store, salt, { ...line, ref: `${thread}-1`, sessionId: `text-${of.n}1` });
    await recordLeft(store, salt, { ...line, ref: `snd_${of.n}${channel}`, purpose: 'reply' });
    // As it was written before threads were kept as a digest.
    await insert(store, 'thread_heard', {
      channel_id: channel,
      thread_id: thread,
      message_ref: `${thread}-1`,
      heard: 1,
      at: AT,
    });
    await insert(store, 'thread_owners', {
      connection: channel,
      thread,
      owner: 'operator',
      set_by: 'operator',
      changed_at: AT,
    });
    await insert(store, 'outreach_skips', { channel, thread, reason: 'unknown', checked_at: AT });
  }
  await insert(store, 'thread_heard', {
    channel_id: 'channel.slack',
    thread_id: threadKey(salt, 'channel.slack', of.dm),
    message_ref: 'th_1',
    heard: 1,
    at: AT,
  });
  await recordTie(store, salt, contact, { phone: '+15555550144' }, AT);
  const sender = {
    sender_address: of.email,
    sender_name: of.name,
    subject: `About ${of.word}`,
    signals_json: '[]',
    notes_json: '[]',
  };
  await insert(store, 'inbound_threads', {
    channel_id: 'channel.gmail',
    thread_id: of.mail,
    session_id: `text-${of.n}2`,
    message_id: `${of.mail}-1`,
    ...sender,
    preview: `Hello ${of.word}`,
    route: 'escalate_or_book',
    held: 0,
    verified: 1,
    seller: 0,
    received_at: AT,
    triaged_at: AT,
  });
  await insert(store, 'quarantine', {
    id: `qrn_${of.n}`,
    channel_id: 'channel.gmail',
    thread_id: of.mail,
    message_id: `${of.mail}-2`,
    ...sender,
    excerpt: `Hello ${of.word}`,
    state: 'released',
    quarantined_at: AT,
  });
  await insert(store, 'value_ratings', {
    item_kind: 'thread',
    channel_id: 'channel.gmail',
    item_id: of.mail,
    version: 1,
    score: 50,
    band: 'together',
    thin: 0,
    kind: 'buy',
    reasons_json: '[]',
    claims_json: JSON.stringify([of.word]),
    red_flags_json: '[]',
    sources_json: '[]',
    fingerprint: 'f',
    request_hash: 'h',
    rated_at: AT,
  });
  await insert(store, 'value_kind_tries', {
    item_kind: 'thread',
    channel_id: 'channel.gmail',
    item_id: of.mail,
    request_hash: 'h',
    failures: 1,
    next_try_at: AT,
  });
  await insert(store, 'dispatches', {
    id: `dsp_${of.n}`,
    source: 'pipeline',
    channel: 'email',
    connection: 'channel.gmail',
    reason: `Met ${of.name}`,
    wording: `Hi ${of.word}`,
    submitted_via: 'cli',
    created_at: AT,
  });
  await insert(store, 'dispatch_items', {
    id: `dit_${of.n}`,
    dispatch_id: `dsp_${of.n}`,
    position: 0,
    ref: of.email,
    name: of.name,
    address: of.email,
    note: of.word,
    contact_id: contact,
    state: 'sent',
    thread: of.mail,
    reply_id: `rpl_${of.n}3`,
    created_at: AT,
    updated_at: AT,
  });
  await insert(store, 'dispatch_outcomes', {
    id: `dou_${of.n}`,
    dispatch_id: `dsp_${of.n}`,
    item_id: `dit_${of.n}`,
    kind: 'replied',
    at: AT,
    message_ref: `${of.mail}-1`,
    thread: of.mail,
    detail: of.word,
  });
  await insert(store, 'booking_requests', {
    id: `bkr_${of.n}`,
    contact_id: `ct_${'0'.repeat(23)}${of.n === 'j' ? 1 : 2}`,
    event_type_id: 'e',
    slot_start: AT,
    slot_end: AT,
    state: 'booked',
    attendee_name: of.name,
    attendee_email: of.email,
    attendee_time_zone: 'UTC',
    note: of.word,
    created_at: AT,
    updated_at: AT,
  });
  await insert(store, 'adapter_kv', {
    key: `channel.gmail/${of.n}/pending`,
    value: JSON.stringify({ contactId: contact, text: `Pending ${of.word}`, thread: { id: of.mail } }),
  });
  await insert(store, 'audit_log', {
    id: `aud_${of.n}${store.slug}`,
    kind: 'reply_dropped',
    actor: 'operator',
    at: AT,
    receptionist_id: store.receptionistId,
    subject_id: `rpl_${of.n}1`,
  });
}

const forgetIt = async (r: Rig, args: string[]) => {
  const { out, err, code } = await r.cli(['contacts', 'forget', 'studio', ...args, '--json']);
  expect(err).toBe('');
  expect(code).toBe(0);
  return JSON.parse(out) as { found: boolean; erased: { messages: number }; notes: string[] };
};

const files = (r: Rig) =>
  bytesUnder(r.home)
    .filter(({ path }) => path.endsWith('.db'))
    .map(({ path }) => path);
const tables = (db: DatabaseSync) =>
  db
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
    .all()
    .map((t) => String(t.name));

/** Every place where one of `needles` is written, as `file table.column: needle`. */
function places(r: Rig, needles: readonly string[]): string[] {
  const found = new Set<string>();
  for (const path of files(r)) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      for (const table of tables(db)) {
        // biome-ignore lint/nursery/noUnsafeSqliteInterpolation: the table names are read from the database's own schema by this test; a table name cannot be a bound parameter.
        const rows = db.prepare(`select * from "${table}"`).all();
        for (const row of rows)
          for (const [column, value] of Object.entries(row))
            for (const needle of needles)
              if (String(value).toLowerCase().includes(needle.toLowerCase()))
                found.add(`${path.slice(r.home.length + 1)} ${table}.${column}: ${needle}`);
      }
    } finally {
      db.close();
    }
  }
  return [...found].sort();
}

async function seeded() {
  const r = await rig({ others: ['sales'] });
  const sales = await r.stores.get(r.slugs.sales as Slug);
  await person(r, { id: 'person-j', phone: PHONE, email: EMAIL });
  await interactions(r, 'person-j', PHONE, 1);
  await call(r, 1, PHONE, { message: true, text: `About ${WORD}.` });
  const jordan = { email: EMAIL, dm: DM, mail: MAIL, word: WORD, name: NAME, n: 'j' };
  const robin = {
    email: OTHER_EMAIL,
    dm: 'D0ROBIN8',
    mail: 'mail-thread-r1',
    word: 'marigold',
    name: 'Robin Example',
    n: 'r',
  };
  await call(r, 2, OTHER_PHONE);
  for (const store of [r.store, sales]) {
    await messages(store, r.salt, jordan);
    await messages(store, r.salt, robin);
  }
  // The install's own file.
  const reg = new DatabaseSync(join(r.home, 'instance.db'));
  const add = (table: string, row: Record<string, Value>) =>
    reg
      .prepare(
        // biome-ignore lint/nursery/noUnsafeSqliteInterpolation: table and column names are literals written in this test; the values are bound parameters.
        `insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row)
          .map(() => '?')
          .join(', ')})`,
      )
      .run(...Object.values(row));
  add('desk_connections', {
    connection_id: 'mail-1',
    provider: 'mail',
    account: 'desk',
    generation: 1,
    state: 'active',
    created_at: 1,
    updated_at: 1,
  });
  for (const of of [jordan, robin]) {
    const row = { connection_id: 'mail-1', generation: 1, source: 'mail', revision: 1, received_at: 1, updated_at: 1 };
    const staged = JSON.stringify({ profile: of.email, name: of.name, text: of.word });
    const thread_key = deskThreadKey('mail-1', of.email);
    add('desk_items', {
      ...row,
      id: `di_${of.n}1`,
      dedupe_key: `mail:a:1:${of.n}1`,
      thread_key,
      state: 'received',
      staged_json: staged,
    });
    add('desk_items', {
      ...row,
      id: `di_${of.n}2`,
      dedupe_key: `mail:a:1:${of.n}2`,
      thread_key,
      state: 'delivered',
      destination: 'sales',
    });
    add('desk_item_events', { item_id: `di_${of.n}1`, type: 'received', actor: 'router', data_json: '{}', at: 1 });
    for (const slug of ['studio', 'sales'])
      add('value_suggestions', {
        id: `vs_${of.n}${slug}`,
        slug,
        item_kind: 'thread',
        channel_id: 'channel.gmail',
        item_id: of.mail,
        request_kind: 'buy',
        rating_version: 1,
        policy_revision: 1,
        score: 50,
        proposed: 'together',
        waits: 0,
        state: 'pending',
        created_at: 1,
        told: 0,
      });
    add('approvals', {
      id: `apv_${of.n}`,
      operation: 'dispatch.submit',
      input_json: JSON.stringify({ people: [{ address: of.email }] }),
      input_hash: of.n,
      summary: `Write to ${of.name}`,
      surface: 'api',
      created_at: 1,
      expires_at: 9e12,
      status: 'pending',
      requester: 'r',
    });
  }
  reg.close();
  const theirs = addressIds(r.salt, { email: EMAIL });
  await r.registry.outgoing.adopt({
    sendId: 'snd_both',
    receptionistId: r.store.receptionistId,
    channelId: 'channel.gmail',
    purpose: 'reply',
    messageRef: 'rpl_x',
    at: AT,
    people: [...theirs, ...addressIds(r.salt, { email: OTHER_EMAIL })],
  });
  const needles = [EMAIL, NAME, WORD, DM, MAIL, PHONE, 'rpl_j', contactIdFor(r.salt, 'phone', PHONE), ...theirs];
  return { r, sales, robin, needles };
}

describe('forgetting a person', () => {
  it('leaves nothing of them in any table of any receptionist, and everybody else as they were', async () => {
    const { r, robin, needles } = await seeded();
    // The search finds them first, in both receptionists, the install's file and its memory.
    const before = places(r, needles);
    for (const where of [
      'receptionists/studio/cardea.db held',
      'receptionists/sales/cardea.db held',
      'instance.db desk_items',
    ])
      expect(
        before.some((place) => place.startsWith(where)),
        where,
      ).toBe(true);
    const others = [robin.email, robin.word, robin.dm, 'rpl_r'];
    const kept = places(r, others);

    const result = await forgetIt(r, ['--email', EMAIL]);
    expect(places(r, needles)).toEqual([]);
    expect(places(r, others)).toEqual(kept);
    expect(result.notes.join(' ')).toContain('A draft that waited in the mailbox itself is still there.');
    expect(result.notes.join(' ')).toContain('1 change(s) that waited for an approval named this person');
    // Seven in each: three replies, a mail, a quarantined one, a place on a list; and the message of the call.
    expect(result.erased.messages).toBe(6 + 6 + 1);
    // The mail to both still keeps the other person from being written to twice.
    expect(await r.registry.outgoing.leftTo(addressIds(r.salt, { email: robin.email }))).toHaveLength(1);
  });

  it('finds a person only another receptionist wrote with', async () => {
    const r = await rig({ others: ['sales'] });
    const sales = await r.stores.get(r.slugs.sales as Slug);
    await messages(sales, r.salt, { email: EMAIL, dm: DM, mail: MAIL, word: WORD, name: NAME, n: 'j' });
    const result = await forgetIt(r, ['--email', EMAIL]);
    expect(result.found).toBe(true);
    expect(places(r, [EMAIL, NAME, WORD, DM, MAIL, 'rpl_j'])).toEqual([]);
  });

  it('keeps that they asked not to be written to, and nothing else of the list', async () => {
    const { r, needles } = await seeded();
    const [contact] = addressIds(r.salt, { email: EMAIL });
    await insert(r.store, 'dispatch_outcomes', {
      id: 'dou_no',
      dispatch_id: 'dsp_j',
      item_id: 'dit_j',
      kind: 'opted_out',
      at: AT,
      message_ref: 'x',
      detail: WORD,
    });
    await forgetIt(r, ['--email', EMAIL]);
    expect(places(r, needles)).toEqual([`receptionists/studio/cardea.db dispatch_items.contact_id: ${contact}`]);
    expect(
      await r.store.all(
        'select o.kind, i.state, i.address from dispatch_outcomes o join dispatch_items i on i.id = o.item_id where i.contact_id = ?',
        [contact],
      ),
    ).toEqual([{ kind: 'opted_out', state: 'closed', address: '' }]);
  });

  it('says which receptionist could not be opened, and forgets them in the others', async () => {
    const { r, needles } = await seeded();
    const reg = new DatabaseSync(join(r.home, 'instance.db'));
    reg
      .prepare(
        "insert into receptionists (id, slug, brand, blurb, state, created_at) values ('rcp_gone', 'gone', 'Gone', '', 'blocked', ?)",
      )
      .run(AT);
    reg.close();
    const result = await forgetIt(r, ['--email', EMAIL]);
    expect(result.notes.join(' ')).toContain('The messages kept by gone could not be opened');
    expect(places(r, needles)).toEqual([]);
  });
});

/** Tables with something of a person in them, all emptied of them by `contacts.forget` or by the row they hang on. */
const CLEANED = `
  adapter_kv address_ties assistant_picks audit_log booking_requests call_action_items call_comparisons call_events call_gaps
  call_labels
  call_notes call_parts call_research call_reviews call_scores call_turns call_usage calls card_updates contact_links
  conversation_index conversation_vectors dispatch_items dispatch_outcomes dispatches find_fts find_lines find_queue
  greeting_picks held_replies inbound_threads intake_interviews kg_edges kg_fts kg_node_keys kg_nodes
  meeting_captures meeting_capture_segments meeting_chat meeting_contacts meeting_fallbacks meeting_followups meeting_live
  mail_looks mail_seen meeting_live_lines meetings memory_conversations memory_conversations_fts message_record messages old_contact_ids
  outreach_skips pairing_attempts pairing_codes quarantine screen_notes thread_heard thread_owners value_kind_tries value_ratings
  approval_secrets approvals desk_item_events desk_items outgoing_send_people outgoing_sends value_feedback value_outcomes
  value_suggestions
  caller_last_receptionist contact_levels contacts_outbox handovers`;
/** Tables that name nobody who writes or calls, with the reason. */
const NOBODY: Record<string, string> = {
  'a2a_peers calendar_stance dispatch_webhook existing_numbers operator_phone operator_calls phone_lines line_assistants desk_connections desk_cursors':
    "the operator's own accounts, calendars, numbers and calls",
  'assistants assistant_faces assistant_greetings role_assistants route_bindings receptionists profile settings install_settings meta schema_migrations daily_brief_config notes_to_config operator_update desk_rule_revisions value_policy_revisions value_autonomy share_config setup_chats':
    'settings, and words the operator wrote for everybody',
  'install_knowledge kg_public kg_public_fts knowledge_reads knowledge_pages knowledge_facts knowledge_looks':
    "the business's own public facts",
  'meeting_states meeting_targets meeting_networking meeting_intro meeting_assistants meeting_cover meeting_cover_say meeting_research meeting_companion meeting_companion_series meeting_sent_for meeting_notes_for meeting_note_claims note_deliveries meeting_runs meeting_phone meeting_phone_calls meeting_stance meeting_objections meeting_rooms meeting_ways_live meeting_way_rooms meeting_way_tries meeting_transcripts meeting_transcript_found':
    'how a meeting is run, by its id',
  'daily_routes daily_notices daily_brief_days daily_brief_requests reply_trust find_state dm_receipts':
    'counts, days and hashes of a message',
  address_stamp: 'a random value that changes when an address does',
  'improve_versions improve_proposals shares share_audit system_audit': 'changes of settings, and who made them',
  outreach_marks: 'that somebody must not be written to: a derived id and nothing else, kept so that it holds',
};

it('every table is on one of the two lists', async () => {
  const r = await rig();
  const there = new Set(
    files(r).flatMap((path) => {
      const db = new DatabaseSync(path, { readOnly: true });
      const names = tables(db).filter((name) => !/_fts_\w+$/.test(name));
      db.close();
      return names;
    }),
  );
  const listed = [CLEANED, ...Object.keys(NOBODY)].flatMap((names) => names.trim().split(/\s+/));
  expect([...there].filter((name) => !listed.includes(name)).sort(), 'does it hold anything of a person?').toEqual([]);
  expect(
    listed.filter((name) => !there.has(name)),
    'no longer there',
  ).toEqual([]);
  expect(listed.length).toBe(new Set(listed).size);
});
