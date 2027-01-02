// The people a receptionist has talked to (PANT-3425), read from its own file: one row per contact id over its
// calls, messages and booking requests, newest first. Every text is what the person gave, so it is untrusted.
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { StoredPerson } from './records.js';

/** How many of the names one contact gave are kept; a shared phone or a test page can be many people. */
const MAX_NAMES = 5;

const SEEN = `
  select contact_id, ended_at as at, null as name, null as phone, null as email, 1 as talk from calls
  union all
  select contact_id, created_at, caller_name, callback_number, null, 0 from messages
  union all
  select contact_id, created_at, attendee_name, attendee_phone, attendee_email, 0 from booking_requests
    where contact_id is not null and origin = 'caller'`;

/** A number as digits only, so "555 0142" finds "+1 (303) 555 0142". */
const DIGITS = ['+', ' ', '-', '(', ')', '.'].reduce((sql, mark) => `replace(${sql}, '${mark}', '')`, 'phone');

const like = (text: string) => `%${text.replace(/[\\%_]/g, (mark) => `\\${mark}`)}%`;

export async function listPeople(
  store: ReceptionistStore,
  { limit, offset, search }: { limit: number; offset: number; search?: string },
): Promise<{ people: StoredPerson[]; total: number }> {
  const words = search?.trim() ?? '';
  const digits = words.replace(/\D/g, '');
  const tests: string[] = [];
  const values: string[] = [];
  if (words !== '') {
    tests.push("name like ? escape '\\'", "email like ? escape '\\'");
    values.push(like(words), like(words));
    // Three digits or more, and nothing but a number's own marks: a search for a phone number.
    if (digits.length >= 3 && /^[\d+ ().-]+$/.test(words)) {
      tests.push(`${DIGITS} like ?`);
      values.push(`%${digits}%`);
    }
  }
  const having =
    tests.length === 0 ? '' : `having max(${tests.map((test) => `coalesce(${test}, 0)`).join(' or ')}) = 1`;
  const grouped = `select contact_id, max(at) as last_at, sum(talk) as conversations from (${SEEN})
    group by contact_id ${having}`;
  const total = (await store.get<{ n: number }>(`select count(*) as n from (${grouped})`, values))?.n ?? 0;
  const rows = await store.all<{ contact_id: string; last_at: string; conversations: number }>(
    `${grouped} order by last_at desc, contact_id limit ? offset ?`,
    [...values, limit, offset],
  );
  if (rows.length === 0) return { people: [], total };
  const details = await store.all<{
    contact_id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
  }>(
    `select contact_id, name, phone, email from (${SEEN})
      where talk = 0 and contact_id in (select value from json_each(?)) order by at desc`,
    [JSON.stringify(rows.map((row) => row.contact_id))],
  );
  const people = rows.map((row): StoredPerson => {
    const own = details.filter((detail) => detail.contact_id === row.contact_id);
    const names = [...new Set(own.flatMap(({ name }) => (name?.trim() ? [name.trim()] : [])))].slice(0, MAX_NAMES);
    return {
      contactId: row.contact_id,
      names,
      phone: own.find((detail) => detail.phone)?.phone ?? null,
      email: own.find((detail) => detail.email)?.email ?? null,
      lastAt: row.last_at,
      conversations: row.conversations,
    };
  });
  return { people, total };
}
