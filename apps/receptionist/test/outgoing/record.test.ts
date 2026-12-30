// s46-record (PANT-4338): what was heard and what really left is on record as it happens, with its words only
// where the recording policy keeps them, and the addresses that may be one person are known for stopping.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { UNKNOWN_CALL_FACTS } from '../../src/calls/sqlite-store.js';
import { deriveContactId } from '../../src/contracts/contact.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { linkContact } from '../../src/knowledge/contact-links.js';
import { recordConversation } from '../../src/outgoing/calls.js';
import { personOf } from '../../src/outgoing/person.js';
import { addressIds, recordHeard, recordOf, recordTie } from '../../src/outgoing/record.js';
import { readConversationLines } from '../../src/replies/conversation.js';
import {
  claimHeldReplyForSend,
  dropHeldReply,
  editHeldReply,
  holdReply,
  markHeldReplySent,
} from '../../src/replies/store.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_APPLICATION_ID, RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore, openStoreForReading, type Store } from '../../src/store/sqlite.js';
import { homeWith } from '../calls-store/fixtures.js';
import { TEXT_SALT, textRig } from '../channels/text/rig.js';
import { onCleanup, receptionistDbPath } from '../store/fixtures.js';

const SALT = 'salt-record-fixture-0001';
const MAIL = 'riley@example.com';
const PHONE = '+12025550147';
const AT = '2026-03-02T10:00:00.000Z';

const all = (db: Store) =>
  db.all<{ direction: string; purpose: string | null; at: string; words: string | null; contact_id: string }>(
    'select direction, purpose, at, words, contact_id from message_record order by seq',
  );

describe('a text conversation is on record while it runs', () => {
  it('has every message with its time when the process is gone in the middle', async () => {
    const says = ['We are, from nine.', 'On Tuesday too.'];
    const r = await textRig({ answer: () => ({ say: says.shift() ?? 'Goodbye.', action: null }) });
    await r.post({ thread: 't1', from: 'U1', text: 'Are you open on Monday?' });
    await r.post({ thread: 't1', from: 'U1', text: 'And on Tuesday?' });

    // Another process reads the file; nothing of the conversation was finished.
    const other = await openStoreForReading(receptionistDbPath(r.home, 'studio'), {
      applicationId: RECEPTIONIST_APPLICATION_ID,
    });
    onCleanup(() => other.close());
    const rows = await all(other);
    expect(rows.map((row) => [row.direction, row.purpose, row.words])).toEqual([
      ['heard', null, 'Are you open on Monday?'],
      ['left', 'answer', 'We are, from nine.'],
      ['heard', null, 'And on Tuesday?'],
      ['left', 'answer', 'On Tuesday too.'],
    ]);
    expect(rows.every((row) => !Number.isNaN(Date.parse(row.at)))).toBe(true);
    expect(new Set(rows.map((row) => row.contact_id))).toEqual(new Set([deriveContactId(TEXT_SALT, 'scripted', 'U1')]));
    expect(await other.all('select id from calls')).toEqual([]);
    await r.close();
  });

  it('keeps the day and the direction, not the words, after "stop recording"', async () => {
    const r = await textRig();
    await r.post({ thread: 't1', from: 'U1', text: 'Please stop recording.' });
    await r.post({ thread: 't1', from: 'U1', text: 'My secret is zirconquartz.' });
    const rows = await all(r.store);
    expect(rows.filter((row) => row.direction === 'heard').map((row) => row.words)).toEqual([
      'Please stop recording.',
      null,
    ]);
    expect(JSON.stringify(rows)).not.toContain('zirconquartz');
    expect(rows.at(-1)).toMatchObject({ direction: 'left', words: null });
    await r.close();
  });

  it('writes a message that opens no conversation, with the fixed line it got', async () => {
    const r = await textRig({ audience: 'operator_only' });
    await r.post({ thread: 't1', from: 'U1', text: 'Hello?' });
    expect((await all(r.store)).map((row) => [row.direction, row.words])).toEqual([
      ['heard', null],
      ['left', null],
    ]);
    await r.close();
  });

  it('takes a group as one address of its own', async () => {
    const r = await textRig();
    await r.post({ thread: 'group-1', from: 'U1', text: 'Hey you', direct: false, mention: true });
    const [heard, left] = await all(r.store);
    expect(heard?.contact_id).toBe(deriveContactId(TEXT_SALT, 'scripted', 'group:group-1'));
    expect(left?.contact_id).toBe(heard?.contact_id);
    await r.close();
  });
});

describe('a held reply', () => {
  const held = async (db: Store) => {
    const made = await holdReply(db, {
      sessionId: 's1',
      channelId: 'channel.gmail',
      threadId: 'th1',
      contactId: deriveContactId(SALT, 'email', MAIL),
      inReplyTo: '<m1@example.com>',
      draftText: 'Tuesday at ten?',
      expireDays: 7,
    });
    if (!made.ok) throw new Error(made.reason);
    return made.reply;
  };
  const heard = async (db: Store) =>
    recordHeard(db, await ensureContactSalt(db), {
      contactId: deriveContactId(SALT, 'email', MAIL),
      channelId: 'channel.gmail',
      threadId: 'th1',
      ref: '<m1@example.com>',
      sessionId: 's1',
      at: AT,
      words: 'When can we meet?',
    });

  it('edited and then dropped was never said', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    const reply = await held(db);
    await editHeldReply(db, reply.id, 'Wednesday at ten?');
    await dropHeldReply(db, reply.id);
    expect(await all(db)).toEqual([]);
  });

  it('edited and sent is on record with the text sent, and the conversation shows that text', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    await heard(db);
    const reply = await held(db);
    await claimHeldReplyForSend(db, reply.id, { editedText: 'Wednesday at ten?' });
    const sent = await markHeldReplySent(db, reply.id, 'Wednesday at ten?', new Date('2026-03-02T11:00:00Z'));
    expect((await all(db)).at(-1)).toMatchObject({ direction: 'left', purpose: 'reply', words: 'Wednesday at ten?' });
    expect((await readConversationLines(db, sent)).map((line) => [line.speaker, line.text])).toEqual([
      ['party', 'When can we meet?'],
      ['receptionist', 'Wednesday at ten?'],
    ]);
  });
});

describe('who may be one person', () => {
  const phoneId = contactIdFor(SALT, 'phone', PHONE);
  const facts = { ...UNKNOWN_CALL_FACTS, channelId: 'channel.phone-plivo', runtimeId: 'carrier-speech' };

  it('a caller who gave a mail address: the call is talk with the person of that address', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    await recordConversation(db, SALT, {
      sessionId: 'call-1',
      contactId: phoneId,
      endedAt: AT,
      spoke: true,
      facts: { ...facts, turns: [{ idx: 0, role: 'party', text: `Write to ${MAIL}, please.` }] },
    });
    const person = await personOf([{ receptionistId: 'r1', db }], SALT, addressIds(SALT, { email: MAIL }));
    expect(person.maybe.has(phoneId)).toBe(true);
    // A tie is not enough to show words or share memory.
    expect(person.known.has(phoneId)).toBe(false);
    const [row] = await recordOf(db, [...person.maybe]);
    expect(row).toMatchObject({ kind: 'call', direction: 'heard', words: null, at: AT });
  });

  it('a caller who was booked with a mail address, also in another receptionist', async () => {
    const { stores, slugs } = await homeWith(['studio', 'personal']);
    const [a, b] = [await stores.get(slugs.studio as never), await stores.get(slugs.personal as never)];
    await a.run(
      `insert into booking_requests (id, contact_id, event_type_id, slot_start, state, attendee_name, attendee_email,
         attendee_time_zone, created_at, updated_at) values ('b1', ?, 'e', ?, 'booked', 'Riley', ?, 'UTC', ?, ?)`,
      [phoneId, AT, MAIL.toUpperCase(), AT, AT],
    );
    const files = [
      { receptionistId: 'r1', db: a },
      { receptionistId: 'r2', db: b },
    ];
    expect((await personOf(files, SALT, addressIds(SALT, { email: MAIL }))).maybe.has(phoneId)).toBe(true);
  });

  it('nobody spoke: nothing was heard', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    await recordConversation(db, SALT, { sessionId: 'c', contactId: phoneId, endedAt: AT, spoke: false, facts });
    expect(await all(db)).toEqual([]);
  });

  it('links that disagree all count, and share nothing', async () => {
    const { stores, slugs } = await homeWith(['studio', 'personal']);
    const [a, b] = [await stores.get(slugs.studio as never), await stores.get(slugs.personal as never)];
    const alias = deriveContactId(SALT, 'slack', 'T1:U1');
    const [one, two] = [contactIdFor(SALT, 'phone', PHONE), contactIdFor(SALT, 'phone', '+12025550148')];
    const link = { aliasId: alias, aliasKind: 'slack', linkedBy: 'operator', at: AT } as const;
    await linkContact(a, { ...link, contactId: one });
    await linkContact(b, { ...link, contactId: two });
    const files = [
      { receptionistId: 'r1', db: a },
      { receptionistId: 'r2', db: b },
    ];
    const person = await personOf(files, SALT, [alias]);
    expect([one, two].every((id) => person.maybe.has(id))).toBe(true);
  });

  it('a line two people share does not make everybody behind it one person', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    await recordTie(db, SALT, phoneId, { email: 'riley@example.com' }, AT);
    await recordTie(db, SALT, phoneId, { email: 'jordan@example.com' }, AT);
    const person = await personOf([{ receptionistId: 'r1', db }], SALT, addressIds(SALT, { email: MAIL }));
    for (const id of addressIds(SALT, { email: 'jordan@example.com' })) expect(person.maybe.has(id)).toBe(false);
  });
});

describe('what an install has from before', () => {
  it('takes over what was sent and heard, and no draft', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-record-'));
    onCleanup(() => rmSync(dir, { recursive: true, force: true }));
    cpSync(RECEPTIONIST_MIGRATIONS, dir, { recursive: true });
    for (const file of ['0091_message_record.sql', '0098_mail_seen.sql']) rmSync(join(dir, file));
    const db = await openStore(':memory:');
    onCleanup(() => db.close());
    await migrate(db, dir);
    const call = (id: string, runtime: string, roles: string[]) =>
      db.transaction(async (tx) => {
        await tx.run(
          `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash,
             outcome_kind, outcome_json, counters_json, recording_state)
           values (?, ?, '2026-03-01T10:00:00.000Z', '2026-03-01T11:00:00.000Z', 'channel.x', ?, 'm', 'h', 'ended', '{}', '{}', 'on')`,
          [id, id, runtime],
        );
        for (const [idx, role] of roles.entries())
          await tx.run('insert into call_turns (call_id, idx, role, text) values (?, ?, ?, ?)', [
            id,
            idx,
            role,
            'words',
          ]);
      });
    await call('phone', 'pipecat', ['assistant', 'party', 'assistant']);
    await call('silent', 'pipecat', ['assistant']);
    await call('chat', 'text', ['party', 'assistant']);
    await call('chat-theirs', 'text', ['party', 'assistant', 'party']);
    for (const [id, state] of [
      ['r1', 'sent'],
      ['r2', 'dropped'],
      ['r3', 'held'],
    ] as const)
      await db.run(
        `insert into held_replies (id, session_id, channel_id, thread_id, contact_id, draft_text, sent_text, state,
           created_at, updated_at, expires_at, sent_at) values (?, ?, 'channel.gmail', 't', 'mail', 'draft', 'as sent', ?, ?, ?, ?, ?)`,
        [id, id, state, AT, AT, AT, state === 'sent' ? AT : null],
      );
    await migrate(db, RECEPTIONIST_MIGRATIONS);
    const rows = await db.all<Record<string, string>>(
      'select contact_id as who, kind, direction, at, words from message_record order by who, seq',
    );
    expect(rows).toEqual([
      { who: 'chat', kind: 'message', direction: 'heard', at: '2026-03-01T10:00:00.000Z', words: null },
      { who: 'chat', kind: 'message', direction: 'left', at: '2026-03-01T10:00:00.000Z', words: null },
      { who: 'chat-theirs', kind: 'message', direction: 'heard', at: '2026-03-01T10:00:00.000Z', words: null },
      { who: 'mail', kind: 'message', direction: 'left', at: AT, words: 'as sent' },
      { who: 'phone', kind: 'call', direction: 'heard', at: '2026-03-01T11:00:00.000Z', words: null },
    ]);
  });
});

describe('a booked meeting', () => {
  it('in which somebody spoke is talk with the person it was booked for', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    const phoneId = contactIdFor(SALT, 'phone', PHONE);
    await db.run(
      `insert into meetings (id, origin, event_uid, original_start, sequence, starts_at, ends_at, state, platform, way_in,
         created_at, updated_at) values ('m1', 'invitation', 'e1', ?, 0, ?, ?, 'ended', 'google_meet', 'link', ?, ?)`,
      [AT, AT, AT, AT, AT],
    );
    await db.run(
      `insert into booking_requests (id, contact_id, event_type_id, slot_start, state, attendee_name, attendee_email,
         attendee_time_zone, created_at, updated_at) values ('b1', ?, 'e', '2026-03-02T10:00:00Z', 'booked', 'Riley', ?, 'UTC', ?, ?)`,
      [phoneId, MAIL, AT, AT],
    );
    await recordConversation(db, SALT, {
      sessionId: 'c1',
      contactId: 'ct_meeting',
      endedAt: AT,
      spoke: true,
      facts: {
        ...UNKNOWN_CALL_FACTS,
        channelId: 'channel.meeting',
        meeting: { id: 'm1', leaveReason: 'ended' as never },
      },
    });
    expect((await all(db)).map((row) => row.contact_id).sort()).toEqual(['ct_meeting', phoneId].sort());
  });
});

describe('looking a person up among many', () => {
  const sender = (db: Store, n: number | string, address = `sender${n}@example.com`) =>
    db.run(
      `insert into inbound_threads (channel_id, thread_id, session_id, sender_address, preview, route, held, verified, seller,
         signals_json, notes_json, received_at, triaged_at)
       values ('channel.gmail', ?, 's', ?, '', 'rolodex_or_deflect', 0, 0, 0, '[]', '[]', ?, ?)`,
      [`t${n}`, address, AT, AT],
    );
  const look = (db: Store, email: string) =>
    personOf([{ receptionistId: 'many', db }], SALT, addressIds(SALT, { email }).slice(0, 1));

  it('reads the addresses once, lets others run meanwhile, and again only after one changed', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    await db.transaction(async (tx) => {
      for (let n = 0; n < 2_000; n++) await sender(tx, n);
    });
    let turns = 0;
    let on = true;
    const turn = () => void (turns++, on && setImmediate(turn));
    setImmediate(turn);
    expect((await look(db, 'sender7@example.com')).emails).toEqual(['sender7@example.com']);
    on = false;
    // Nothing else could have run if the file was read in one go.
    expect(turns).toBeGreaterThan(5);
    const all = vi.spyOn(db, 'all');
    const read = () => all.mock.calls.filter(([sql]) => /from inbound_threads/.test(String(sql))).length;
    for (let n = 0; n < 20; n++) await look(db, `sender${n}@example.com`);
    await recordHeard(db, SALT, { contactId: 'ct_1', channelId: 'channel.slack', ref: 'm1', at: AT });
    await look(db, 'sender1@example.com');
    expect(read()).toBe(0);
    await sender(db, 'new', 'late@example.com');
    expect((await look(db, 'late@example.com')).emails).toEqual(['late@example.com']);
    await db.run("update inbound_threads set sender_address = 'moved@example.com' where thread_id = 'tnew'");
    expect((await look(db, 'moved@example.com')).emails).toEqual(['moved@example.com']);
    expect((await look(db, 'late@example.com')).emails).toEqual([]);
    await db.run("delete from inbound_threads where thread_id = 'tnew'");
    expect((await look(db, 'moved@example.com')).emails).toEqual([]);
    expect(read()).toBe(3);
  });

  it('a tag at a relay is nobody else’s', async () => {
    const { stores, slugs } = await homeWith(['studio']);
    const db = await stores.get(slugs.studio as never);
    for (const tag of ['one', 'two']) await sender(db, tag, `reply+${tag}@relay.example`);
    expect([...(await look(db, 'reply+one@relay.example')).emails].sort()).toEqual([
      'reply+one@relay.example',
      'reply@relay.example',
    ]);
    const [bare = ''] = addressIds(SALT, { email: 'reply@relay.example' });
    const person = await personOf([{ receptionistId: 'many', db }], SALT, [bare], ['reply@relay.example']);
    expect(person.emails).toEqual(['reply@relay.example']);
  });
});
