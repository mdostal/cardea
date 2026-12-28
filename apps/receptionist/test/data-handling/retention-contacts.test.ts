// M5.75: only contacts nobody gave a relation to expire, and only when nothing was heard of them.
import { describe, expect, it } from 'vitest';
import { BY, call, person, retentionSettings, rig } from './support.js';

const DAY = 86_400_000;
const PHONES = ['+15555550101', '+15555550102', '+15555550103', '+15555550104'] as const;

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
