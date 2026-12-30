// Which address ids may be one person (s46-record, D179). Two kinds of knowledge, and they do not weigh the same:
//
// - the same address under its two ids, and a link (`contact_links`) of any receptionist of the install, are the
//   person. When links disagree, all of them count here.
// - a tie is two addresses that were given together: on a call, in a booking, on one contact card. It is one step and
//   no further, so a shared line does not make everybody behind it one person.
//
// All of this only stops messages. It opens no memory, and words are shown for `known` addresses only, never for a tie.
import type { Store } from '../store/sqlite.js';
import { addressIds } from './record.js';

/** One receptionist's file, opened for reading. */
export interface InstallFile {
  readonly receptionistId: string;
  readonly db: Store;
}

export interface Person {
  /** The ids that are this person: the address itself and what it is linked to. */
  readonly known: ReadonlySet<string>;
  /** `known` and every id that may be them. */
  readonly maybe: ReadonlySet<string>;
}

type Pairs = Map<string, Set<string>>;
const join = (pairs: Pairs, a: string, b: string) => {
  if (a === b) return;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    const set = pairs.get(from) ?? new Set<string>();
    set.add(to);
    pairs.set(from, set);
  }
};

const EMAIL_LINE = /(?:^|\n)\s*e-?mail\s*:\s*<?([^\s<>@]+@[^\s<>]+?)>?[.,;]?\s*(?:\n|$)/i;

/** Everything the files say about which ids belong together. */
async function readPairs(files: readonly InstallFile[], salt: string): Promise<{ same: Pairs; ties: Pairs }> {
  const same: Pairs = new Map();
  const ties: Pairs = new Map();
  /** All ids of one address: they are the same address, whatever else is known. */
  const address = (of: { email?: string | null; phone?: string | null }): string | undefined => {
    const [first, ...others] = addressIds(salt, of);
    for (const other of others) join(same, first as string, other);
    return first;
  };
  const together = (ids: readonly (string | null | undefined)[]) => {
    const [first, ...others] = ids.filter((id): id is string => typeof id === 'string' && id !== '');
    for (const other of others) join(ties, first as string, other);
  };
  for (const { db } of files) {
    for (const link of await db.all<{ a: string; b: string }>(
      'select alias_contact_id as a, contact_id as b from contact_links',
    ))
      join(same, link.a, link.b);
    for (const tie of await db.all<{ a: string; b: string }>('select contact_id as a, other_id as b from address_ties'))
      join(ties, tie.a, tie.b);
    for (const b of await db.all<{ contact: string | null; email: string | null; phone: string | null }>(
      'select distinct contact_id as contact, attendee_email as email, attendee_phone as phone from booking_requests',
    ))
      together([b.contact, address({ email: b.email }), address({ phone: b.phone })]);
    for (const m of await db.all<{ contact: string; phone: string | null; note: string | null }>(
      'select contact_id as contact, callback_number as phone, note from messages where callback_number is not null or note is not null',
    ))
      together([
        m.contact,
        address({ email: EMAIL_LINE.exec(m.note ?? '')?.[1] ?? null }),
        address({ phone: m.phone }),
      ]);
    const cards = new Map<string, string[]>();
    for (const key of await db.all<{ node: string; kind: 'email' | 'phone'; value: string }>(
      `select k.node_id as node, k.kind, k.value from kg_node_keys k join kg_nodes n on n.id = k.node_id
        where n.kind = 'person' and k.kind in ('email', 'phone')`,
    )) {
      const id = address({ [key.kind]: key.value });
      if (id !== undefined) cards.set(key.node, [...(cards.get(key.node) ?? []), id]);
    }
    for (const ids of cards.values()) together(ids);
  }
  return { same, ties };
}

function closure(start: Iterable<string>, pairs: Pairs): Set<string> {
  const found = new Set(start);
  for (const id of found) for (const next of pairs.get(id) ?? []) found.add(next);
  return found;
}

/** The person behind an address, as far as the receptionists of this install can tell. */
export async function personOf(files: readonly InstallFile[], salt: string, ids: readonly string[]): Promise<Person> {
  const { same, ties } = await readPairs(files, salt);
  const known = closure(ids, same);
  const tied = [...known].flatMap((id) => [...(ties.get(id) ?? [])]);
  return { known, maybe: new Set([...known, ...closure(tied, same)]) };
}
