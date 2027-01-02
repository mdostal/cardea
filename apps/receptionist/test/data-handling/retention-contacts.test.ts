// M5.75: only contacts nobody gave a relation to expire, and only when nothing was heard of them.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { hasSomethingToExpire } from '../../src/core/data-handling.js';
import { ERASE_PENDING_KEY } from '../../src/data-handling/pending.js';
import { deskThreadKey } from '../../src/desk/thread-key.js';
import { addressIds } from '../../src/outgoing/record.js';
import { expireHeldReplies, holdReply } from '../../src/replies/store.js';
import { BY, call, person, type Rig, retentionSettings, rig } from './support.js';

const DAY = 86_400_000;
const PHONES = ['+13125550101', '+13125550102', '+13125550103', '+13125550104'] as const;

describe('the retention sweep on contacts (M5.75)', () => {
  it('only unprivileged idle contacts expire', async () => {
    const r = await rig();
    await person(r, { id: 'idle', phone: PHONES[0], relation: 'imported' });
    await person(r, { id: 'active', phone: PHONES[1], relation: 'imported' });
    await person(r, { id: 'client', phone: PHONES[2], relation: 'client' });
    // Written by hand before relations existed: nobody said it may go.
    await person(r, { id: 'unset', phone: PHONES[3] });
    // The nodes were written just now; the sweep is run as if 100 days had passed since (400 for the client).
    const written = Date.now();
    const now = new Date(written + 100 * DAY);
    await r.store.run('update kg_nodes set created_at = ?, updated_at = ? where id = ?', [
      new Date(now.getTime() - 400 * DAY).toISOString(),
      new Date(now.getTime() - 400 * DAY).toISOString(),
      'client',
    ]);
    const old = await call(r, 1, PHONES[0], { endedAt: new Date(written).toISOString(), message: true });
    const recent = await call(r, 2, PHONES[1], { endedAt: new Date(now.getTime() - 5 * DAY).toISOString() });
    await retentionSettings(r, { contacts_days: 90 });

    const data = await r.open({ now });
    const dry = await data.retention({ dryRun: true }, BY);
    expect(dry.contacts).toEqual({ people: 1, calls: 1, messages: 1 });
    expect(await r.graph.getNode('idle')).toBeDefined();

    expect((await data.retention({ dryRun: false }, BY)).contacts).toEqual(dry.contacts);
    await data.close();
    expect(await r.graph.getNode('idle')).toBeUndefined();
    for (const id of ['active', 'client', 'unset']) expect(await r.graph.getNode(id), id).toBeDefined();
    expect(await r.store.all('select id from calls')).toEqual([{ id: recent }]);
    expect(await r.store.all('select 1 from messages where call_id = ?', [old])).toEqual([]);
  });

  it('a number shared with somebody who has a relation keeps both', async () => {
    const r = await rig();
    await person(r, { id: 'imported', phone: PHONES[0], relation: 'imported' });
    await person(r, { id: 'client', name: 'Robin Example', phone: PHONES[0], relation: 'client' });
    await retentionSettings(r, { contacts_days: 90 });
    const data = await r.open({ now: new Date(Date.now() + 400 * DAY) });
    expect((await data.retention({ dryRun: false }, BY)).contacts.people).toBe(0);
    await data.close();
    expect(await r.graph.getNode('imported')).toBeDefined();
  });

  it('which greeting and which assistant a caller had last expire with them (PANT-3657)', async () => {
    const r = await rig();
    await person(r, { id: 'client', phone: PHONES[1], relation: 'client' });
    const now = Date.now();
    const [stranger, client, recent] = PHONES.map((phone) => r.contactId(phone)) as [string, string, string];
    const pick = async (contact: string, at: number) => {
      await r.store.run(
        `insert into greeting_picks (contact_id, assistant, line, parts_json, picked_at, open) values (?, 'ada', 'Hi.', '{}', ?, 0)`,
        [contact, at],
      );
      await r.store.run(
        `insert into assistant_picks (contact_id, assistant, picked_at, assistant_from, open) values (?, 'ada', ?, 'mix', 0)`,
        [contact, at],
      );
    };
    await pick(stranger, now - 100 * DAY);
    await pick(client, now - 100 * DAY);
    await pick(recent, now - 10 * DAY);
    await retentionSettings(r, { contacts_days: 90 });
    const data = await r.open({ now: new Date(now) });
    await data.retention({ dryRun: true }, BY);
    expect(await r.store.all('select 1 from greeting_picks')).toHaveLength(3);
    await data.retention({ dryRun: false }, BY);
    await data.close();
    for (const table of ['greeting_picks', 'assistant_picks']) {
      const left = await r.store.all<{ contact_id: string }>(`select contact_id from ${table}`);
      expect(left.map((row) => row.contact_id).sort(), table).toEqual([client, recent].sort());
    }
  });
});

const EMAIL = 'jordan@example.com';
type Value = string | number | null;
const fill = (row: Record<string, Value>) =>
  `(${Object.keys(row).join(', ')}) values (${Object.keys(row)
    .map(() => '?')
    .join(', ')})`;

/** The install's own file, as another process sees it. */
const registry = <T>(r: Rig, use: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(r.home, 'instance.db'));
  try {
    return use(db);
  } finally {
    db.close();
  }
};

describe('what an idle contact does not take with them (PANT-4339)', () => {
  /** An imported contact nothing was heard of for 100 days, with a period of 90. */
  async function idle() {
    const r = await rig({ others: ['sales'] });
    await person(r, { id: 'idle', phone: PHONES[0], email: EMAIL, relation: 'imported' });
    await retentionSettings(r, { contacts_days: 90 });
    const now = new Date(Date.now() + 100 * DAY);
    const sweep = async () => {
      const data = await r.open({ now });
      const report = await data.retention({ dryRun: false }, BY);
      await data.close();
      return report;
    };
    const [contact] = addressIds(r.salt, { email: EMAIL }) as [string];
    return { r, now, hourAgo: new Date(now.getTime() - 3_600_000).toISOString(), sweep, contact };
  }

  /** The shared desk, an unknown end of another receptionist and a waiting change, all naming the person. */
  async function inTheInstall(r: Rig, at: string) {
    registry(r, (db) => {
      const add = (table: string, row: Record<string, Value>) =>
        db.prepare(`insert into ${table} ${fill(row)}`).run(...Object.values(row));
      add('desk_connections', {
        connection_id: 'mail-1',
        provider: 'mail',
        account: 'desk',
        generation: 1,
        state: 'active',
        created_at: 1,
        updated_at: 1,
      });
      add('desk_items', {
        id: 'di_1',
        connection_id: 'mail-1',
        generation: 1,
        source: 'mail',
        revision: 1,
        received_at: Date.parse(at),
        updated_at: Date.parse(at),
        dedupe_key: 'mail:a:1:1',
        thread_key: deskThreadKey('mail-1', EMAIL),
        state: 'received',
        staged_json: JSON.stringify({ profile: EMAIL, name: 'Jordan', text: 'Are you there?' }),
      });
      add('approvals', {
        id: 'apv_1',
        operation: 'dispatch.submit',
        input_json: JSON.stringify({
          people: [1, 2, 3].map((n) => ({ address: `p${n}@example.org` })).concat({ address: EMAIL }),
        }),
        input_hash: 'h',
        summary: 'Write to four people',
        surface: 'api',
        created_at: 1,
        expires_at: 9e12,
        status: 'pending',
        requester: 'r',
      });
    });
    const sales = await r.stores.get(r.slugs.sales as never);
    await r.registry.outgoing.adopt({
      sendId: 'snd_unknown',
      receptionistId: sales.receptionistId,
      channelId: 'channel.gmail',
      purpose: 'reply',
      messageRef: 'rpl_x',
      at,
      people: addressIds(r.salt, { email: EMAIL }),
    });
  }
  const installHolds = (r: Rig) =>
    registry(r, (db) => ({
      desk: db.prepare('select id from desk_items').all().length,
      waiting: db.prepare("select id from approvals where status = 'pending' and input_json <> '{}'").all().length,
      sends: db.prepare("select send_id from outgoing_sends where state = 'unknown'").all().length,
    }));

  it('the shared desk, a send of another receptionist and a waiting change; asked for, they go and it is said', async () => {
    const { r, hourAgo, sweep } = await idle();
    await inTheInstall(r, hourAgo);
    expect((await sweep()).contacts.people).toBe(1);
    expect(await r.graph.getNode('idle')).toBeUndefined();
    expect(installHolds(r)).toEqual({ desk: 1, waiting: 1, sends: 1 });

    const data = await r.open();
    const { notes } = await data.forget({ email: EMAIL }, BY);
    await data.close();
    expect(installHolds(r)).toEqual({ desk: 0, waiting: 0, sends: 0 });
    expect(notes.join(' ')).toContain('1 change(s) that waited for an approval named this person');
  });

  it.each(['a place on a list', 'a mail that came in', 'a mail held back as a scam', 'a reply whose end is unknown'])(
    'somebody with %s is not idle',
    async (what) => {
      const { r, hourAgo, sweep, contact } = await idle();
      const add = (table: string, row: Record<string, Value>) =>
        r.store.run(`insert into ${table} ${fill(row)}`, Object.values(row));
      const mail = {
        channel_id: 'channel.gmail',
        thread_id: 'g1',
        sender_address: EMAIL,
        signals_json: '[]',
        notes_json: '[]',
      };
      if (what === 'a place on a list') {
        await add('dispatches', {
          id: 'dsp_1',
          source: 'pipeline',
          channel: 'email',
          connection: 'channel.gmail',
          reason: 'Met',
          wording: 'Hi',
          submitted_via: 'cli',
          created_at: hourAgo,
        });
        await add('dispatch_items', {
          id: 'dit_1',
          dispatch_id: 'dsp_1',
          position: 0,
          ref: 'a',
          address: EMAIL,
          contact_id: contact,
          state: 'queued',
          created_at: hourAgo,
          updated_at: hourAgo,
        });
      } else if (what === 'a mail that came in')
        await add('inbound_threads', {
          ...mail,
          session_id: 's1',
          preview: 'Hello',
          route: 'escalate_or_book',
          held: 0,
          verified: 1,
          seller: 0,
          received_at: hourAgo,
          triaged_at: hourAgo,
        });
      else if (what === 'a mail held back as a scam')
        await add('quarantine', {
          ...mail,
          id: 'qrn_1',
          excerpt: 'Hello',
          state: 'quarantined',
          quarantined_at: hourAgo,
        });
      else {
        const old = await holdReply(r.store, { ...draft(contact), now: new Date() });
        if (!old.ok) throw new Error(old.reason);
        await r.store.run("update held_replies set state = 'sent', send_unknown = 1 where id = ?", [old.reply.id]);
      }
      expect((await sweep()).contacts.people).toBe(0);
      expect(await r.graph.getNode('idle')).toBeDefined();
    },
  );

  const draft = (contactId: string) => ({
    sessionId: 's1',
    channelId: 'channel.gmail',
    threadId: 'g1',
    contactId,
    draftText: 'Hello.',
    expireDays: 60,
  });

  it('our own draft that ran out is not a sign of them', async () => {
    const { r, now, sweep } = await idle();
    await holdReply(r.store, { ...draft(r.contactId(PHONES[0])), now: new Date(now.getTime() - 99 * DAY) });
    expect(await expireHeldReplies(r.store, new Date(now.getTime() - 39 * DAY))).toHaveLength(1);
    expect((await sweep()).contacts.people).toBe(1);
  });

  it('a reply that waited past its time keeps nobody: the sweep drops it and says so', async () => {
    const { r, now, sweep } = await idle();
    const waits = await holdReply(r.store, {
      ...draft(r.contactId(PHONES[0])),
      now: new Date(now.getTime() - 95 * DAY),
    });
    if (!waits.ok) throw new Error(waits.reason);
    const report = await sweep();
    expect(report.contacts.people).toBe(1);
    expect(report.notes.join(' ')).toContain('1 reply(ies) that waited too long');
    expect(await r.store.all("select 1 from held_replies where state = 'held'")).toEqual([]);
  });

  it('an erase the operator asked for that stopped half way is finished as asked', async () => {
    const { r, hourAgo, sweep } = await idle();
    // Nobody is idle, and in the end no period is set at all.
    await r.store.run('delete from settings');
    expect(await hasSomethingToExpire(r.home, r.slug)).toBe(false);
    await inTheInstall(r, hourAgo);
    await r.store.run('insert into meta (key, value) values (?, ?)', [
      ERASE_PENDING_KEY,
      JSON.stringify({
        contactIds: addressIds(r.salt, { email: EMAIL }),
        nodeIds: ['idle'],
        localNodeIds: ['idle'],
        asked: [EMAIL],
      }),
    ]);
    expect(await hasSomethingToExpire(r.home, r.slug)).toBe(true);
    await sweep();
    expect(await r.store.all('select 1 from meta where key = ?', [ERASE_PENDING_KEY])).toEqual([]);
    expect(installHolds(r)).toEqual({ desk: 0, waiting: 0, sends: 0 });
  });
});
