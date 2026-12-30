// Which address ids may be one person (s46-record, D179). Two kinds of knowledge, and they do not weigh the same:
//
// - the same address under its two ids, and a link (`contact_links`) of any receptionist of the install, are the
//   person. When links disagree, all of them count here.
// - a tie is two addresses that were given together: on a call, in a booking, on one contact card. It is one step and
//   no further, so a shared line does not make everybody behind it one person.
//
// All of this only stops messages. It opens no memory, and words are shown for `known` addresses only, never for a tie.
import { mailAddress, oneMailbox, spellingsOf } from '../contracts/mail-address.js';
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
  /** The mail addresses of `maybe` that stand somewhere in plain. */
  readonly emails: readonly string[];
  /** The ids in `maybe` of an address nobody can name, which may be a mail address. */
  readonly unnamed: readonly string[];
}

type Pairs = Map<string, Set<string>>;
const point = (pairs: Pairs, from: string, to: string) => {
  if (from === to) return;
  const set = pairs.get(from) ?? new Set<string>();
  set.add(to);
  pairs.set(from, set);
};
const join = (pairs: Pairs, a: string, b: string) => {
  point(pairs, a, b);
  point(pairs, b, a);
};

const EMAIL_LINE = /(?:^|\n)\s*e-?mail\s*:\s*<?([^\s<>@]+@[^\s<>]+?)>?[.,;]?\s*(?:\n|$)/i;

/** The ids of one address, and of the other ways to write it. */
interface Derived {
  readonly ids: readonly string[];
  readonly spellings: readonly { readonly id: string; readonly email: string; readonly same: boolean }[];
}

function derive(salt: string, of: { email?: string | null; phone?: string | null }): Derived {
  const ids = addressIds(salt, of);
  // Another way to write it: at Google the same mailbox. Elsewhere the one without a tag may be theirs as well; from that
  // one to somebody's tag there is no way back.
  const written = of.email ? mailAddress(of.email) : undefined;
  const spellings = (written === undefined ? [] : spellingsOf(written)).flatMap((email) =>
    addressIds(salt, { email }).map((id) => ({ id, email, same: email === written || oneMailbox(email) })),
  );
  return { ids, spellings };
}

/** Which ids the addresses of one file say belong together. */
class Known {
  readonly same: Pairs = new Map();
  readonly ties: Pairs = new Map();
  /** Every id of an address that stands in plain, with the address when it is one of mail. */
  readonly plain = new Map<string, string | undefined>();

  /** Takes in an address; gives the id it goes by. */
  add({ ids, spellings }: Derived, email: string | null | undefined): string | undefined {
    const [first, ...others] = ids;
    if (first === undefined) return undefined;
    for (const id of ids) this.plain.set(id, email?.trim().toLowerCase());
    for (const other of others) join(this.same, first, other);
    for (const { id, email: spelling, same } of spellings) {
      if (same) join(this.same, first, id);
      else point(this.ties, first, id);
      if (!this.plain.has(id)) this.plain.set(id, spelling);
    }
    return first;
  }

  together(ids: readonly (string | null | undefined)[]): void {
    const [first, ...others] = ids.filter((id): id is string => typeof id === 'string' && id !== '');
    for (const other of others) join(this.ties, first as string, other);
  }
}

/** A look into a file holds the process no longer than this at a time: calls are live in it. */
const SLICE_MS = 2;
const later = setImmediate;
function slices(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return undefined;
    return new Promise((resolve) =>
      later(() => {
        since = performance.now();
        resolve();
      }),
    );
  };
}

/** Everything one file holds about its addresses. `before`: what was derived for the last one, by address. */
async function read(db: Store, salt: string, before: ReadonlyMap<string, Derived>) {
  const known = new Known();
  const derived = new Map<string, Derived>();
  const slice = slices();
  const address = (kind: 'email' | 'phone', value: string | null | undefined): string | undefined => {
    if (!value) return undefined;
    const key = `${kind}:${value}`;
    const of = derived.get(key) ?? before.get(key) ?? derive(salt, { [kind]: value });
    derived.set(key, of);
    return known.add(of, kind === 'email' ? value : undefined);
  };
  // Whom mail came from and is written to: their address in plain, so that the mailbox can be searched for it.
  for (const table of [
    'select distinct sender_address as email from inbound_threads',
    'select distinct sender_address as email from quarantine',
    `select distinct coalesce(mail_to, json_extract(kept_mail, '$.to')) as email from held_replies
      where mail_to is not null or kept_mail is not null`,
    `select distinct i.address as email from dispatch_items i join dispatches d on d.id = i.dispatch_id
      where d.channel = 'email'`,
  ])
    for (const { email } of await db.all<{ email: string }>(table)) {
      if (email?.includes('@')) address('email', email);
      await slice();
    }
  for (const b of await db.all<{ contact: string | null; email: string | null; phone: string | null }>(
    'select distinct contact_id as contact, attendee_email as email, attendee_phone as phone from booking_requests',
  )) {
    known.together([b.contact, address('email', b.email), address('phone', b.phone)]);
    await slice();
  }
  for (const m of await db.all<{ contact: string; phone: string | null; note: string | null }>(
    'select contact_id as contact, callback_number as phone, note from messages where callback_number is not null or note is not null',
  )) {
    known.together([m.contact, address('email', EMAIL_LINE.exec(m.note ?? '')?.[1]), address('phone', m.phone)]);
    await slice();
  }
  const cards = new Map<string, string[]>();
  for (const key of await db.all<{ node: string; kind: 'email' | 'phone'; value: string }>(
    `select k.node_id as node, k.kind, k.value from kg_node_keys k join kg_nodes n on n.id = k.node_id
      where n.kind = 'person' and k.kind in ('email', 'phone')`,
  )) {
    const id = address(key.kind, key.value);
    if (id !== undefined) cards.set(key.node, [...(cards.get(key.node) ?? []), id]);
    await slice();
  }
  for (const ids of cards.values()) known.together(ids);
  return { known, derived };
}

/** What was last read of each receptionist's file, by the stamp the file had then (`address_stamp`). */
const kept = new Map<string, { key: string; read: ReturnType<typeof read> }>();

/** What a file says about its addresses. It is read again only after one of them changed. */
export async function knownIn({ receptionistId, db }: InstallFile, salt: string): Promise<Known> {
  const row = await db.get<{ stamp: string }>('select hex(stamp) as stamp from address_stamp');
  const key = `${row?.stamp ?? ''} ${salt}`;
  const had = kept.get(receptionistId);
  // Whoever began to read it may have closed the file meanwhile: then it is read here.
  if (had?.key === key) {
    const shared = await had.read.catch(() => undefined);
    if (shared !== undefined) return shared.known;
  }
  const before = had?.key.endsWith(` ${salt}`) ? await had.read.catch(() => undefined) : undefined;
  const work = read(db, salt, before?.derived ?? new Map());
  kept.set(receptionistId, { key, read: work });
  return (await work).known;
}

async function closure(
  start: Iterable<string>,
  next: (ids: readonly string[]) => Promise<string[]> | string[],
): Promise<Set<string>> {
  const found = new Set(start);
  for (let fresh = [...found]; fresh.length > 0; ) {
    fresh = [...new Set(await next(fresh))].filter((id) => !found.has(id));
    for (const id of fresh) found.add(id);
  }
  return found;
}

/**
 * The person behind an address, as far as the receptionists of this install can tell. `emails`: addresses a message goes
 * to in plain, so that another spelling of one is found too.
 */
export async function personOf(
  files: readonly InstallFile[],
  salt: string,
  ids: readonly string[],
  emails: readonly string[] = [],
): Promise<Person> {
  const named = new Known();
  for (const email of emails) named.add(derive(salt, { email }), email);
  const all = [named];
  for (const file of files) all.push(await knownIn(file, salt));
  const step = async (of: readonly string[], pairs: 'same' | 'ties', sql: string): Promise<string[]> => {
    const found = of.flatMap((id) => all.flatMap((one) => [...(one[pairs].get(id) ?? [])]));
    const asked = JSON.stringify(of);
    for (const { db } of files) found.push(...(await db.all<{ id: string }>(sql, [asked, asked])).map((row) => row.id));
    return found;
  };
  const same = (of: readonly string[]) =>
    step(
      of,
      'same',
      `select contact_id as id from contact_links where alias_contact_id in (select value from json_each(?))
       union select alias_contact_id from contact_links where contact_id in (select value from json_each(?))`,
    );
  const known = await closure(ids, same);
  const tied = await step(
    [...known],
    'ties',
    `select other_id as id from address_ties where contact_id in (select value from json_each(?))
     union select contact_id from address_ties where other_id in (select value from json_each(?))`,
  );
  const maybe = new Set([...known, ...(await closure(tied, same))]);
  const plain = (id: string) => all.map((one) => one.plain.get(id)).find((email) => email !== undefined);
  // The ids that are known from a tie to be a mail address, or may be.
  const given = new Set<string>();
  for (const { db } of files)
    for (const { id } of await db.all<{ id: string }>(
      `select distinct other_id as id from address_ties
        where other_id in (select value from json_each(?)) and (kind is null or kind <> 'phone')`,
      [JSON.stringify([...maybe])],
    ))
      given.add(id);
  return {
    known,
    maybe,
    emails: [...new Set([...maybe].flatMap((id) => plain(id) ?? []))],
    unnamed: [...given].filter((id) => !all.some((one) => one.plain.has(id))),
  };
}
