// PANT-3425: the call list says who called and what about, and `contacts.list` finds a person by name, email or
// number. Both read one receptionist's own file; what callers gave is withheld without `read_sensitive`.
import { describe, expect, it } from 'vitest';
import { openBookingStore } from '../../src/booking/index.js';
import type { Slug } from '../../src/store/slug.js';
import { callWithMessage, context, facts, homeWith, invoke, message, seed } from './fixtures.js';

interface Listed {
  calls: { id: string; caller_name: string | null; about: string | null }[];
}
interface People {
  people: { contact_id: string; names: { name: string }[]; phone: string; email: string; conversations: number }[];
  total: number;
}

const LONG = `${'The caller asked about a waiting room for a second practice. '.repeat(3)}${'word '.repeat(60)}`;

async function seeded() {
  const f = await homeWith(['studio', 'other']);
  await seed(f, 'studio', [
    callWithMessage(1),
    callWithMessage(2, { message: message(2, { callerName: 'Dana_Ortiz' }), summary: LONG }),
    // No message: the name comes from the booking request made during the call.
    {
      callId: 'call-0003',
      contactId: 'contact-3',
      outcome: { kind: 'ended', why: 'completed' },
      endedAt: '2026-12-01T10:05:00.000Z',
      facts: facts(),
    },
    // Neither: the caller gave no name.
    {
      callId: 'call-0004',
      contactId: 'contact-4',
      outcome: { kind: 'ended', why: 'completed' },
      endedAt: '2026-12-01T10:06:00.000Z',
      facts: facts(),
    },
  ]);
  const bookings = await openBookingStore(await f.stores.get(f.slugs.studio as Slug));
  await bookings.create({
    // Asked for during the third call.
    now: '2026-12-01T10:03:00.000Z',
    contactId: 'contact-3',
    eventTypeId: 'intro',
    slotStart: '2026-12-02T15:00:00.000Z',
    state: 'requested',
    attendeeName: 'Priya Shah',
    attendeeEmail: 'priya.shah@example.com',
    attendeeTimeZone: 'America/Chicago',
  });
  return f;
}

describe('who called and what about (PANT-3425)', () => {
  it('the call list carries the name and the start of the summary, only with read_sensitive', async () => {
    const f = await seeded();
    const { calls } = (await invoke(context(f), 'calls.list', { slug: 'studio' })) as Listed;
    const of = (id: string) => calls.find((call) => call.id === id);
    expect(of('call-0001')).toMatchObject({
      caller_name: 'Example Caller 1',
      about: 'The caller asked for a call back about a project.',
    });
    expect(of('call-0002')?.about?.length).toBeLessThanOrEqual(201);
    expect(of('call-0002')?.about).toMatch(/practice\.$/);
    expect(of('call-0003')?.caller_name).toBe('Priya Shah');
    expect(of('call-0004')).toMatchObject({ caller_name: null, about: null });

    const plain = (await invoke(context(f, ['read']), 'calls.list', { slug: 'studio' })) as Listed;
    expect(plain.calls).toHaveLength(4);
    expect(plain.calls.every((call) => call.caller_name === null && call.about === null)).toBe(true);
  });

  it('lists people newest first, in pages, and finds them by name, email or number', async () => {
    const f = await seeded();
    const list = async (input: object = {}) =>
      (await invoke(context(f), 'contacts.list', { slug: 'studio', ...input })) as People;
    const all = await list();
    expect(all.total).toBe(4);
    expect(all.people.map((person) => person.contact_id)).toEqual(['contact-4', 'contact-3', 'contact-2', 'contact-1']);
    expect(all.people[1]).toMatchObject({
      names: [{ name: 'Priya Shah' }],
      email: 'priya.shah@example.com',
      conversations: 1,
      level: null,
    });
    expect(all.people[0]).toMatchObject({ names: [], phone: null, email: null });

    const second = await list({ limit: 2, offset: 2 });
    expect(second.total).toBe(4);
    expect(second.people.map((person) => person.contact_id)).toEqual(['contact-2', 'contact-1']);

    const ids = async (search: string) => (await list({ search })).people.map((person) => person.contact_id);
    expect(await ids('priya')).toEqual(['contact-3']);
    expect(await ids('SHAH@example')).toEqual(['contact-3']);
    expect(await ids('555-0101')).toEqual(['contact-1']);
    // A search is text, never a pattern.
    expect(await ids('dana_')).toEqual(['contact-2']);
    expect(await ids('%')).toEqual([]);

    // Another receptionist's people are its own (D10).
    expect(((await invoke(context(f), 'contacts.list', { slug: 'other' })) as People).total).toBe(0);
  });

  it('one device several people used keeps every name, newest first', async () => {
    const f = await homeWith(['studio']);
    const same = (n: number, callerName: string) =>
      callWithMessage(n, { contactId: 'contact-x', message: message(n, { contactId: 'contact-x', callerName }) });
    await seed(f, 'studio', [same(1, 'Lee Novak'), same(2, 'Tom Becker'), same(3, 'Lee Novak')]);
    const { people } = (await invoke(context(f), 'contacts.list', { slug: 'studio' })) as People;
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ conversations: 3, names: [{ name: 'Lee Novak' }, { name: 'Tom Becker' }] });
  });
});
