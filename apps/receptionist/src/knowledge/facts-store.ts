// The checked list of the Knowledge screen (PANT-3520), in the receptionist's own file (migration 0069): readings of
// a site and their pages, and the facts found, written or changed by a person. Nothing a conversation reads is here.
// A later reading only adds what is new or changed: what a person kept, dropped, edited or wrote is never overwritten.
import { createHash } from 'node:crypto';
import type { Store } from '../store/sqlite.js';
import type { SiteEnd, SitePageState } from './site.js';
import { FACT_GROUPS, type FactGroup, type FactKind, type FoundFact, kindOf } from './site-facts.js';
import type { FoundLook, LookField } from './site-look.js';

/** What callers may hear, or what only tells the receptionists how to act. */
export const FACT_USES = ['say', 'never_say', 'put_through'] as const;
export type FactUse = (typeof FACT_USES)[number];
export const FACT_ORIGINS = ['site', 'file', 'text', 'hand', 'talk'] as const;
export type FactOrigin = (typeof FACT_ORIGINS)[number];
export const FACT_STATES = ['open', 'kept', 'dropped', 'shared'] as const;
export type FactState = (typeof FACT_STATES)[number];
export const READING_STATES = ['reading', 'done', 'stopped', 'too_slow', 'failed'] as const;
export type ReadingState = (typeof READING_STATES)[number];

/** At most this many facts wait to be checked; what is found after that is counted as left out. */
export const OPEN_FACTS_MAX = 300;
/** At most this many facts are in the list at all, dropped ones included. */
export const FACTS_MAX = 1000;
/** A reading that did not move for this long ended with its process. */
export const READING_DEAD_MS = 3 * 60_000;

export interface Fact {
  id: number;
  group: FactGroup;
  kind: FactKind;
  use: FactUse;
  title: string;
  body: string;
  origin: FactOrigin;
  source: string | null;
  line: number | null;
  quote: string | null;
  state: FactState;
  edited: boolean;
  change: 'new' | 'changed';
  gone: boolean;
  replaces: number | null;
  entryId: string | null;
  sharedTitle: string | null;
  sharedBody: string | null;
}

export interface Reading {
  id: number;
  address: string;
  state: ReadingState;
  reason: string | null;
  leftOut: number;
  startedAt: string;
  endedAt: string | null;
  pages: { number: number; url: string; state: SitePageState; facts: number }[];
}

interface FactRow {
  id: number;
  grp: FactGroup;
  kind: FactKind;
  use: FactUse;
  title: string;
  body: string;
  origin: FactOrigin;
  source: string | null;
  line: number | null;
  quote: string | null;
  found_grp: string | null;
  found_title: string | null;
  found_body: string | null;
  state: FactState;
  edited: number;
  change: 'new' | 'changed';
  gone: number;
  replaces: number | null;
  entry_id: string | null;
  shared_title: string | null;
  shared_body: string | null;
}

const factOf = (row: FactRow): Fact => ({
  id: row.id,
  group: row.grp,
  kind: row.kind,
  use: row.use,
  title: row.title,
  body: row.body,
  origin: row.origin,
  source: row.source,
  line: row.line,
  quote: row.quote,
  state: row.state,
  edited: row.edited === 1,
  change: row.change,
  gone: row.gone === 1,
  replaces: row.replaces,
  entryId: row.entry_id,
  sharedTitle: row.shared_title,
  sharedBody: row.shared_body,
});

const rowsOf = (store: Store) => store.all<FactRow>('select * from knowledge_facts order by id');

/** Every fact, dropped ones included, by group and in the order they were found. */
export async function listFacts(store: Store): Promise<Fact[]> {
  const facts = (await rowsOf(store)).map(factOf);
  return FACT_GROUPS.flatMap((group) => facts.filter((fact) => fact.group === group));
}

/** The facts an approval would share now, and the name of exactly this list with exactly these words. */
export function keptList(facts: readonly Fact[]): { id: string; facts: Fact[] } {
  const kept = facts.filter(({ state }) => state === 'kept');
  const words = kept
    .map(({ id, kind, use, title, body }) => [id, kind, use, title, body])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  return { id: createHash('sha256').update(JSON.stringify(words), 'utf8').digest('hex').slice(0, 16), facts: kept };
}

// --- readings ------------------------------------------------------------------------------------

const iso = (ms: number): string => new Date(ms).toISOString();

/** Starts a reading; undefined while another one still runs. */
export function startReading(store: Store, address: string, now: number): Promise<number | undefined> {
  return store.transaction(async (tx) => {
    await buryDead(tx, now);
    if ((await tx.get("select id from knowledge_reads where state = 'reading'")) !== undefined) return undefined;
    // Only the last reading is shown, so older ones go.
    await tx.run('delete from knowledge_pages');
    await tx.run('delete from knowledge_reads');
    await tx.run("insert into knowledge_reads (address, state, started_at, beat_at) values (?, 'reading', ?, ?)", [
      address,
      iso(now),
      iso(now),
    ]);
    return (await tx.get<{ id: number }>('select max(id) as id from knowledge_reads'))?.id;
  });
}

async function buryDead(tx: Store, now: number): Promise<void> {
  await tx.run(
    "update knowledge_reads set state = 'stopped', ended_at = beat_at where state = 'reading' and beat_at < ?",
    [iso(now - READING_DEAD_MS)],
  );
}

/** Marks that the reading moves; false once it was stopped or replaced. */
export async function beatReading(store: Store, id: number, now: number): Promise<boolean> {
  await store.run("update knowledge_reads set beat_at = ? where id = ? and state = 'reading'", [iso(now), id]);
  const row = await store.get<{ stop_asked: number }>(
    "select stop_asked from knowledge_reads where id = ? and state = 'reading'",
    [id],
  );
  return row?.stop_asked === 0;
}

/** Asks the running reading to stop; false when none runs. */
export function stopReading(store: Store, now: number): Promise<boolean> {
  return store.transaction(async (tx) => {
    await buryDead(tx, now);
    const row = await tx.get<{ id: number }>("select id from knowledge_reads where state = 'reading'");
    if (row === undefined) return false;
    await tx.run('update knowledge_reads set stop_asked = 1 where id = ?', [row.id]);
    return true;
  });
}

export async function endReading(
  store: Store,
  id: number,
  end: SiteEnd,
  reason: string | undefined,
  now: number,
): Promise<void> {
  await store.run(
    "update knowledge_reads set state = ?, reason = ?, ended_at = ?, beat_at = ? where id = ? and state = 'reading'",
    [end, reason ?? null, iso(now), iso(now), id],
  );
}

/** The last reading, with its pages. One whose process ended is shown as stopped. */
export async function lastReading(store: Store, now: number): Promise<Reading | undefined> {
  const row = await store.get<{
    id: number;
    address: string;
    state: ReadingState;
    reason: string | null;
    left_out: number;
    started_at: string;
    beat_at: string;
    ended_at: string | null;
  }>('select * from knowledge_reads order by id desc limit 1');
  if (row === undefined) return undefined;
  const dead = row.state === 'reading' && row.beat_at < iso(now - READING_DEAD_MS);
  return {
    id: row.id,
    address: row.address,
    state: dead ? 'stopped' : row.state,
    reason: row.reason,
    leftOut: row.left_out,
    startedAt: row.started_at,
    endedAt: dead ? row.beat_at : row.ended_at,
    pages: await store.all('select number, url, state, facts from knowledge_pages where read_id = ? order by number', [
      row.id,
    ]),
  };
}

// --- finding -------------------------------------------------------------------------------------

export interface Merged {
  /** Facts that were not in the list before, or say something else now. */
  added: number;
  /** Found but not listed, because the list is full. */
  leftOut: number;
}

/** Puts one page of a reading, and what it says, into the list. `seen` holds the facts this reading met. */
export function addPage(
  store: Store,
  readId: number,
  page: { url: string; state: SitePageState; facts: readonly FoundFact[]; leftOut: number },
  seen: Set<number>,
  now: number,
): Promise<Merged> {
  return store.transaction(async (tx) => {
    const merged =
      page.state === 'read' ? await merge(tx, page.facts, 'site', page.url, seen, now) : { added: 0, leftOut: 0 };
    const last = await tx.get<{ n: number | null }>('select max(number) as n from knowledge_pages where read_id = ?', [
      readId,
    ]);
    await tx.run('insert into knowledge_pages (read_id, number, url, state, facts) values (?, ?, ?, ?, ?)', [
      readId,
      (last?.n ?? 0) + 1,
      page.url,
      page.state,
      page.facts.length,
    ]);
    await tx.run('update knowledge_reads set left_out = left_out + ? where id = ?', [
      page.leftOut + merged.leftOut,
      readId,
    ]);
    return merged;
  });
}

/** Puts what a file or pasted text says into the list. */
export function addFound(
  store: Store,
  facts: readonly FoundFact[],
  origin: 'file' | 'text',
  source: string,
  now: number,
): Promise<Merged> {
  return store.transaction((tx) => merge(tx, facts, origin, source, new Set(), now));
}

async function merge(
  tx: Store,
  found: readonly FoundFact[],
  origin: FactOrigin,
  source: string,
  seen: Set<number>,
  now: number,
): Promise<Merged> {
  let rows = await rowsOf(tx);
  const fresh: FoundFact[] = [];
  // Every fact whose words are known is met first, so that one of two with the same title is not taken for the other.
  for (const fact of found) {
    const known = rows.find(
      (row) =>
        (row.found_grp === fact.group && row.found_title === fact.title && row.found_body === fact.body) ||
        (row.title === fact.title && row.body === fact.body) ||
        // The same sentence on several pages of a site is one fact.
        (fact.body.length > 40 && row.found_grp === fact.group && row.found_body === fact.body),
    );
    if (known === undefined) {
      fresh.push(fact);
      continue;
    }
    seen.add(known.id);
    if (known.gone === 1) await tx.run('update knowledge_facts set gone = 0 where id = ?', [known.id]);
  }
  const result: Merged = { added: 0, leftOut: 0 };
  let open = rows.filter((row) => row.state === 'open').length;
  let all = rows.length;
  for (const fact of fresh) {
    const before = rows.find(
      (row) =>
        row.source === source && row.found_grp === fact.group && row.found_title === fact.title && !seen.has(row.id),
    );
    // A fact nobody looked at yet, or one that was dropped with other words, makes room for what the page says now.
    const making = before !== undefined && (before.state === 'dropped' || (before.state === 'open' && !before.edited));
    if ((open >= OPEN_FACTS_MAX || all >= FACTS_MAX) && !making) {
      result.leftOut += 1;
      continue;
    }
    if (making) {
      await tx.run('delete from knowledge_facts where id = ?', [before.id]);
      all -= 1;
      if (before.state === 'open') open -= 1;
    } else if (before !== undefined) {
      // One waiting change at a time for a fact that was kept.
      const waiting = rows.filter((row) => row.replaces === before.id && row.state === 'open' && !row.edited);
      for (const row of waiting) {
        await tx.run('delete from knowledge_facts where id = ?', [row.id]);
        all -= 1;
        open -= 1;
      }
      seen.add(before.id);
    }
    const change = before === undefined ? 'new' : making && before.state === 'open' ? before.change : 'changed';
    const replaces = before === undefined ? null : making ? before.replaces : before.id;
    seen.add(await insert(tx, { ...fact, use: 'say', origin, source, state: 'open', change, replaces }, now));
    result.added += 1;
    open += 1;
    all += 1;
    rows = await rowsOf(tx);
  }
  // What this very page said the last time and does not say any more.
  for (const row of rows) {
    if (row.origin !== origin || row.source !== source || seen.has(row.id) || row.state === 'dropped') continue;
    if (row.state === 'open' && !row.edited) await tx.run('delete from knowledge_facts where id = ?', [row.id]);
    else await tx.run('update knowledge_facts set gone = 1 where id = ?', [row.id]);
  }
  return result;
}

interface NewFact {
  group: FactGroup;
  kind: FactKind;
  use: FactUse;
  title: string;
  body: string;
  origin: FactOrigin;
  source: string | null;
  line?: number;
  quote?: string;
  state: FactState;
  change: 'new' | 'changed';
  replaces: number | null;
}

async function insert(tx: Store, fact: NewFact, now: number): Promise<number> {
  const found = fact.origin !== 'hand';
  await tx.run(
    `insert into knowledge_facts (grp, kind, use, title, body, origin, source, line, quote, found_grp, found_title,
      found_body, state, change, replaces, created_at, changed_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fact.group,
      fact.kind,
      fact.use,
      fact.title,
      fact.body,
      fact.origin,
      fact.source,
      fact.line ?? null,
      fact.quote ?? null,
      found ? fact.group : null,
      found ? fact.title : null,
      found ? fact.body : null,
      fact.state,
      fact.change,
      fact.replaces,
      iso(now),
      iso(now),
    ],
  );
  return (await tx.get<{ id: number }>('select last_insert_rowid() as id'))?.id as number;
}

// --- deciding ------------------------------------------------------------------------------------

/** A decision that cannot be made as asked; fixed text, nothing was changed. */
export class FactRefusal extends Error {
  override readonly name = 'FactRefusal';
}

const gone = (id: number): FactRefusal =>
  new FactRefusal(`Fact ${id} is not in the list any more; read the list again. Nothing was changed.`);

/** Adds a fact a person wrote; it is kept, since they wrote it. */
export function addByHand(
  store: Store,
  fact: { group: FactGroup; use: FactUse; title: string; body: string },
  now: number,
  origin: 'hand' | 'talk' = 'hand',
): Promise<number> {
  return store.transaction(async (tx) => {
    const rows = await rowsOf(tx);
    const same = rows.find((row) => row.use === fact.use && row.title === fact.title && row.body === fact.body);
    if (same !== undefined && same.state !== 'dropped') {
      throw new FactRefusal('The list has this very fact already. Nothing was changed.');
    }
    if (rows.length >= FACTS_MAX) throw new FactRefusal('The list is full. Nothing was changed.');
    if (same !== undefined) await tx.run('delete from knowledge_facts where id = ?', [same.id]);
    return insert(
      tx,
      {
        ...fact,
        kind: kindOf(fact.group),
        origin,
        source: null,
        state: origin === 'hand' ? 'kept' : 'open',
        change: 'new',
        replaces: null,
      },
      now,
    );
  });
}

/** Changes the words of a fact; that keeps it. Callers go on hearing a shared one as it was until it is approved. */
export function editFact(
  store: Store,
  id: number,
  patch: { title?: string | undefined; body?: string | undefined; group?: FactGroup | undefined },
  now: number,
): Promise<void> {
  return store.transaction(async (tx) => {
    const row = (await rowsOf(tx)).find((one) => one.id === id);
    if (row === undefined) throw gone(id);
    const group = patch.group ?? row.grp;
    await tx.run(
      "update knowledge_facts set title = ?, body = ?, grp = ?, kind = ?, edited = 1, state = 'kept', changed_at = ? where id = ?",
      [
        patch.title ?? row.title,
        patch.body ?? row.body,
        group,
        group === row.grp ? row.kind : kindOf(group),
        iso(now),
        id,
      ],
    );
    await takePlace(tx, { ...row, state: 'kept' });
  });
}

/** Keeps, drops or takes back facts by id: an id names exactly the words that were shown. All of it, or nothing. */
export function decideFacts(
  store: Store,
  { keep, drop, undo }: { keep: readonly number[]; drop: readonly number[]; undo: readonly number[] },
  now: number,
): Promise<void> {
  return store.transaction(async (tx) => {
    const all = [...keep, ...drop, ...undo];
    if (new Set(all).size !== all.length) throw new FactRefusal('A fact was named twice. Nothing was changed.');
    for (const id of all) {
      const row = (await rowsOf(tx)).find((one) => one.id === id);
      if (row === undefined) throw gone(id);
      if (row.entry_id !== null && !keep.includes(id)) {
        throw new FactRefusal(
          `Callers can hear fact ${id}. Stop sharing it first: cardea knowledge remove. Nothing was changed.`,
        );
      }
      if (keep.includes(id)) {
        if (row.state === 'shared') continue;
        await setState(tx, id, 'kept', now);
        await takePlace(tx, row);
      } else if (undo.includes(id)) await setState(tx, id, 'open', now);
      else if (row.replaces !== null) {
        // The person holds on to the older words: the page's new ones are remembered with it, so they are not
        // offered again, and what it says stays as it is.
        await tx.run(
          'update knowledge_facts set found_grp = ?, found_title = ?, found_body = ?, edited = 1 where id = ?',
          [row.found_grp, row.found_title, row.found_body, row.replaces],
        );
        await tx.run('delete from knowledge_facts where id = ?', [id]);
      } else await setState(tx, id, 'dropped', now);
    }
  });
}

const setState = (tx: Store, id: number, state: FactState, now: number) =>
  tx.run('update knowledge_facts set state = ?, changed_at = ? where id = ?', [state, iso(now), id]);

/** A kept change takes the place of the fact it changes, and with it the entry callers hear. */
async function takePlace(tx: Store, row: FactRow): Promise<void> {
  if (row.replaces === null) return;
  const old = (await rowsOf(tx)).find((one) => one.id === row.replaces);
  await tx.run(
    'update knowledge_facts set replaces = null, entry_id = ?, shared_title = ?, shared_body = ? where id = ?',
    [old?.entry_id ?? null, old?.shared_title ?? null, old?.shared_body ?? null, row.id],
  );
  if (old !== undefined) await tx.run('delete from knowledge_facts where id = ?', [old.id]);
}

/** Marks facts as shared with the words they were shared with. */
export function markShared(
  store: Store,
  shared: readonly { fact: Fact; entryId: string | null }[],
  now: number,
): Promise<void> {
  return store.transaction(async (tx) => {
    for (const { fact, entryId } of shared) {
      await tx.run(
        `update knowledge_facts set state = 'shared', entry_id = ?, shared_title = ?, shared_body = ?, changed_at = ?
         where id = ? and title = ? and body = ?`,
        [entryId, fact.title, fact.body, iso(now), fact.id, fact.title, fact.body],
      );
    }
  });
}

/** Forgets the entry of facts whose entry was removed: callers do not hear them, so they count as dropped. */
export function markRemoved(store: Store, entryIds: ReadonlySet<string>, now: number): Promise<void> {
  return store.transaction(async (tx) => {
    for (const row of await rowsOf(tx)) {
      if (row.entry_id === null || entryIds.has(row.entry_id)) continue;
      const state = row.state === 'shared' ? 'dropped' : row.state;
      await tx.run(
        'update knowledge_facts set entry_id = null, shared_title = null, shared_body = null, state = ?, changed_at = ? where id = ?',
        [state, iso(now), row.id],
      );
    }
  });
}

// --- the company's look --------------------------------------------------------------------------

export interface Look {
  id: number;
  field: LookField;
  value: string;
  image: string | null;
  state: 'open' | 'kept' | 'dropped';
}

/** Offers what the home page shows; what was decided about before stays decided, and older offers go. */
export function offerLooks(store: Store, looks: readonly FoundLook[]): Promise<void> {
  return store.transaction(async (tx) => {
    await tx.run("delete from knowledge_looks where state = 'open'");
    for (const { field, value, image } of looks) {
      await tx.run(
        'insert into knowledge_looks (field, value, image) values (?, ?, ?) on conflict (field, value) do nothing',
        [field, value, image ?? null],
      );
    }
  });
}

export const listLooks = (store: Store): Promise<Look[]> =>
  store.all<Look>('select id, field, value, image, state from knowledge_looks order by id');

export function decideLooks(store: Store, keep: readonly number[], drop: readonly number[]): Promise<void> {
  return store.transaction(async (tx) => {
    const looks = await listLooks(tx);
    for (const id of [...keep, ...drop]) {
      if (!looks.some((look) => look.id === id)) {
        throw new FactRefusal('That is not offered any more; read the list again. Nothing was changed.');
      }
      await tx.run('update knowledge_looks set state = ? where id = ?', [keep.includes(id) ? 'kept' : 'dropped', id]);
    }
  });
}
