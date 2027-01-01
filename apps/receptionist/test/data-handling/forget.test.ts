// M5.70 and what goes with it: one person is erased everywhere Cardea stores them, and nobody else is.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withApprovalsStore } from '../../src/control/approvals/store.js';
import { addressIds, recordHeard, recordTie } from '../../src/outgoing/record.js';
import {
  bytesUnder,
  call,
  interactions,
  localRecording,
  NAME,
  OTHER_PHONE,
  PHONE,
  person,
  RARE_WORD,
  rig,
  rows,
  takeoverRow,
} from './support.js';

const EMAIL = 'jordan@example.com';

describe('contacts.forget (M5.70)', () => {
  it('one person is erased everywhere', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: EMAIL });
    await interactions(r, 'person-a', PHONE, 3);
    const first = await call(r, 1, PHONE, { message: true, recordingId: 'RElocal1', text: `About ${RARE_WORD}.` });
    const second = await call(r, 2, PHONE);
    const file = localRecording(r, 'RElocal1.wav');
    await takeoverRow(r, first);
    await person(r, { id: 'person-b', name: 'Robin Example', phone: OTHER_PHONE });
    const theirs = await call(r, 3, OTHER_PHONE, { message: true, recordingId: 'REother' });
    const otherFile = localRecording(r, 'REother.wav');
    // The greeting each heard last and the assistant they met (PANT-3657).
    for (const phone of [PHONE, OTHER_PHONE]) {
      await r.store.run(
        `insert into greeting_picks (contact_id, assistant, line, parts_json, picked_at, open) values (?, 'ada', 'Hi.', '{}', 1, 0)`,
        [r.contactId(phone)],
      );
      await r.store.run(
        `insert into assistant_picks (contact_id, assistant, picked_at, assistant_from, open) values (?, 'ada', 1, 'mix', 0)`,
        [r.contactId(phone)],
      );
    }

    const { out, err, code, asked } = await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE, '--json']);
    expect(err).toBe('');
    expect(code).toBe(0);
    // The person sees the counts before they confirm.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('2 call(s)');
    expect(asked[0]).toContain('1 message(s), 1 recording(s)');

    const result = JSON.parse(out);
    expect(result).toMatchObject({
      found: true,
      adapter: 'memory.builtin',
      erased: { people: 1, knowledge: 4, calls: 2, turns: 4, events: 2, messages: 1, audit: 3 },
      recordings: { deleted: 1, held_by_provider_not_erased: 0 },
    });
    expect(result.notes.join(' ')).toContain('Backups made earlier still hold this person');

    expect(existsSync(file)).toBe(false);
    expect(await r.graph.getNode('person-a')).toBeUndefined();
    expect(await r.graph.lookup('email', EMAIL)).toEqual([]);
    expect(await r.graph.listNodes({ kind: 'interaction' })).toEqual([]);
    const mine = r.contactId(PHONE);
    for (const sql of [
      'select 1 from calls where contact_id = ?',
      'select 1 from messages where contact_id = ?',
      'select 1 from greeting_picks where contact_id = ?',
      'select 1 from assistant_picks where contact_id = ?',
      'select 1 from kg_node_keys where contact_id = ?',
      'select 1 from adapter_kv where instr(key, ?) > 0',
      'select 1 from audit_log where subject_id = ?',
    ]) {
      expect(await r.store.all(sql, [mine]), sql).toEqual([]);
    }
    for (const id of [first, second]) {
      expect(await r.store.all('select 1 from audit_log where subject_id = ? or session_id = ?', [id, id])).toEqual([]);
    }
    expect(await r.store.get("select 1 from meta where key = 'erase_pending'")).toBeUndefined();

    // The other person is whole.
    expect(existsSync(otherFile)).toBe(true);
    expect(await r.graph.getNode('person-b')).toBeDefined();
    expect(await r.store.all('select id from calls')).toEqual([{ id: theirs }]);
    expect(await rows(r, 'call_turns')).toBe(2);
    expect(await rows(r, 'call_events')).toBe(1);
    expect(await rows(r, 'messages')).toBe(1);
    expect(await rows(r, 'greeting_picks')).toBe(1);
    expect(await rows(r, 'assistant_picks')).toBe(1);
    expect(
      await r.memory.get(`call/${theirs}`, {
        contact: { contactId: r.contactId(OTHER_PHONE), assurance: 'carrier_attested' },
      }),
    ).toBeDefined();

    // One audit row: counts and who asked, nothing that says who was erased.
    const audit = await r.store.all<Record<string, unknown>>("select * from audit_log where kind = 'contact_erased'");
    expect(audit).toHaveLength(1);
    expect(JSON.parse(String(audit[0]?.counts_json))).toMatchObject({ calls: 2, messages: 1, recordings_deleted: 1 });
    const text = JSON.stringify(audit);
    for (const secret of [PHONE, PHONE.slice(1), NAME, EMAIL, mine, first, 'person-a']) {
      expect(text).not.toContain(secret);
    }
  });

  it('an email finds the person and every number of theirs', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: EMAIL });
    await r.graph.setKeys('person-a', [
      { kind: 'email', value: EMAIL },
      { kind: 'phone', value: PHONE },
      { kind: 'phone', value: OTHER_PHONE },
    ]);
    await call(r, 1, PHONE);
    await call(r, 2, OTHER_PHONE);
    // What was heard and what left is kept under the address itself, which for mail is an id of its own (PANT-4338).
    for (const [i, contactId] of addressIds(r.salt, { email: EMAIL }).entries())
      await recordHeard(r.store, r.salt, {
        contactId,
        channelId: 'channel.gmail',
        ref: `m${i}`,
        at: '2026-01-01T00:00:00Z',
      });
    await recordTie(r.store, r.salt, r.contactId(PHONE), { email: EMAIL }, '2026-01-01T00:00:00Z');
    // What a search of the mailbox found of them before a message was sent (s46-gmail).
    const [mail] = addressIds(r.salt, { email: EMAIL });
    await r.store.run(
      "insert into mail_seen values ('channel.gmail', ?, 'g1', 'g1', 't1', 'left', '2026-01-01T00:00:00Z', 'Hello')",
      [mail],
    );
    await r.store.run("insert into mail_looks values ('channel.gmail', ?, '2026-01-01T00:00:00Z', 0)", [mail]);
    const data = await r.open();
    const result = await data.forget({ email: 'Jordan@Example.com' }, { actor: 'operator', via: 'cli' });
    await data.close();
    expect(result.erased).toMatchObject({ people: 1, calls: 2 });
    expect(await rows(r, 'calls')).toBe(0);
    expect(await rows(r, 'message_record')).toBe(0);
    expect(await rows(r, 'address_ties')).toBe(0);
    expect(await rows(r, 'mail_seen')).toBe(0);
    expect(await rows(r, 'mail_looks')).toBe(0);
  });

  it('nothing changes when the person at the terminal does not confirm', async () => {
    const r = await rig();
    await call(r, 1, PHONE, { message: true });
    const { err, code } = await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE], 'no');
    expect(code).toBe(1);
    expect(err).toContain('Cancelled; nothing changed.');
    const yes = await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE, '--yes']);
    expect(yes.code).toBe(1);
    expect(await rows(r, 'calls')).toBe(1);
    expect(await rows(r, 'messages')).toBe(1);
  });

  it('a run that stopped half way is finished by the next one, and a third finds nothing', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: EMAIL });
    await call(r, 1, PHONE, { message: true, channelId: 'phone', recordingId: 'REheld' });
    let reachable = false;
    const erasers = () => ({
      async delete() {
        if (!reachable) throw new Error('connection reset');
      },
    });
    const stopped = await r.open({ erasers });
    await expect(stopped.forget({ email: EMAIL }, { actor: 'operator', via: 'cli' })).rejects.toThrow(
      /could not be reached.*Run the command again to finish/,
    );
    await stopped.close();
    // The node, and with it the way from the email to the number, is gone; the calls are still there.
    expect(await r.graph.getNode('person-a')).toBeUndefined();
    expect(await rows(r, 'calls')).toBe(1);

    reachable = true;
    const again = await r.open({ erasers });
    const result = await again.forget({ email: EMAIL }, { actor: 'operator', via: 'cli' });
    expect(result).toMatchObject({ found: true, erased: { calls: 1, messages: 1 }, recordings: { deleted: 1 } });
    expect(await again.forget({ email: EMAIL }, { actor: 'operator', via: 'cli' })).toMatchObject({ found: false });
    await again.close();
    expect(await rows(r, 'calls')).toBe(0);
    expect(await r.store.all("select 1 from audit_log where kind = 'contact_erased'")).toHaveLength(1);
  });

  it('an approval that asked for the erase keeps no number once it is decided', async () => {
    const r = await rig();
    await call(r, 1, PHONE, { message: true });
    const { createTerminalApprovals } = await import('../../src/control/approvals/terminal.js');
    const { operations } = await import('../../src/operations/index.js');
    const port = createTerminalApprovals({ home: r.home, ops: operations, services: r.services });
    const asked = await port.request({
      operation: 'contacts.forget',
      receptionistSlug: 'studio',
      input: { slug: 'studio', phone: PHONE },
      summary: `Erase ${PHONE}`,
      surface: 'api',
    });
    const { out, code, err } = await r.cli(['approve', asked.id], 'approve');
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(out).toContain('1 call(s)');
    expect(await rows(r, 'calls')).toBe(0);
    // Not in the instance database either, nor in any other file of the home.
    for (const file of bytesUnder(r.home)) expect(file.text.includes(PHONE), file.path).toBe(false);
  });

  it('a second request that names them goes too; the one being carried out ends as applied (PANT-4339)', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: EMAIL });
    const { createTerminalApprovals } = await import('../../src/control/approvals/terminal.js');
    const { operations } = await import('../../src/operations/index.js');
    const port = createTerminalApprovals({ home: r.home, ops: operations, services: r.services });
    const ask = (named: Record<string, string>) =>
      port.request({
        operation: 'contacts.forget',
        receptionistSlug: 'studio',
        input: { slug: 'studio', ...named },
        summary: `Erase ${Object.values(named)[0]}`,
        surface: 'api',
      });
    const contact = r.contactId(PHONE);
    const [first, second] = [await ask({ phone: PHONE }), await ask({ contact })];
    const { out, code } = await r.cli(['approve', first.id], 'approve');
    expect(code).toBe(0);
    expect(out).toContain('1 change(s) that waited');
    const statuses = await Promise.all(
      [first, second].map(async ({ id }) => (await withApprovalsStore(r.home, (store) => store.get(id)))?.status),
    );
    expect(statuses).toEqual(['applied', 'expired']);
    for (const file of bytesUnder(r.home).filter(({ path }) => path.includes('instance.db')))
      for (const theirs of [PHONE, contact]) expect(file.text.includes(theirs), file.path).toBe(false);
  });

  it.each([
    ['their number', { phone: PHONE }],
    ['their mail address', { email: EMAIL }],
  ])('named by %s, a waiting change that has any address of their card goes (PANT-4339)', async (_what, named) => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: EMAIL });
    const { createTerminalApprovals } = await import('../../src/control/approvals/terminal.js');
    const { operations } = await import('../../src/operations/index.js');
    const port = createTerminalApprovals({ home: r.home, ops: operations, services: r.services });
    const ask = (operation: string, input: Record<string, unknown>) =>
      port.request({ operation, receptionistSlug: 'studio', input, summary: 'Asked', surface: 'api' });
    const spaced = `${PHONE.slice(0, 2)} ${PHONE.slice(2, 5)} ${PHONE.slice(5, 8)} ${PHONE.slice(8)}`;
    const theirs = [
      await ask('contacts.forget', { slug: 'studio', phone: PHONE }),
      await ask('contacts.forget', { slug: 'studio', email: EMAIL }),
      ...(await Promise.all(
        [EMAIL, spaced].map((address) => ask('dispatch.submit', { slug: 'studio', people: [{ address, note: 'Hi' }] })),
      )),
    ];
    const other = await ask('dispatch.submit', { slug: 'studio', people: [{ address: OTHER_PHONE }] });
    const data = await r.open();
    await data.forget(named, { actor: 'operator', via: 'cli' });
    await data.close();
    const status = async ({ id }: { id: string }) =>
      (await withApprovalsStore(r.home, (store) => store.get(id)))?.status;
    expect(await Promise.all(theirs.map(status))).toEqual(theirs.map(() => 'expired'));
    expect(await status(other)).toBe('pending');
  });
});
