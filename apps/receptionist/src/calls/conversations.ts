// What `conversations.list`, `.people` and `.find` read of one receptionist's own file (PANT-3747). Each function reads
// one file; the operation merges what several give, so nothing here knows of another receptionist (D10). Texts and
// numbers are outside data. The time of a conversation is when it ended, as in every other list of calls.
import type { Store } from '../store/sqlite.js';
import { CALL_SELECT, type CallRow, toStoredCall } from './call-row.js';
import type { StoredCall } from './records.js';

/**
 * What a stored conversation is: a phone call, one in a meeting, a typed one with a guest, the operator's test, or one
 * the operator marked spam (PANT-4926). A conversation marked a test is a test, whatever channel it came in on.
 */
export const CONVERSATION_TYPES = ['call', 'meeting', 'typed', 'test', 'spam'] as const;
export type ConversationType = (typeof CONVERSATION_TYPES)[number];

/**
 * What a list may be narrowed to: a type, the phone calls that were missed or left a message, or what the operator put
 * away (PANT-4926). An archived conversation is in `archived` only, of every type; every other kind leaves it out.
 */
export const CONVERSATION_KINDS = [
  'call',
  'missed',
  'message',
  'meeting',
  'typed',
  'test',
  'spam',
  'archived',
] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

/** What the operator can say a conversation was (PANT-4926); `real` changes nothing of where it is listed. */
export const CALL_LABELS = ['real', 'test', 'spam'] as const;
export type CallLabel = (typeof CALL_LABELS)[number];

/** What is listed when nothing is asked for: everything but the operator's own tests, spam and what was put away. */
export const LISTED_KINDS: readonly ConversationKind[] = ['call', 'meeting', 'typed'];

/** What came of a conversation, or was made of it since (PANT-3892): each narrows a list, and is a figure of Insights. */
export const CONVERSATION_MARKS = [
  'answered',
  'put_through',
  'reached',
  'hung_up',
  'unread',
  'booked',
  'withheld',
  'scored',
  'rated_good',
  'rated_needs_work',
  'follow_up_open',
  'follow_up_late',
] as const;
export type ConversationMark = (typeof CONVERSATION_MARKS)[number];

/** The records `find` looks for. */
export const RECORD_KINDS = ['conversation', 'message', 'meeting', 'booking', 'thread'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface ConversationFilter {
  /** The id of a phone line. */
  line?: string | undefined;
  /** From this time on, and before that one, as `toISOString` writes them. */
  since?: string | undefined;
  until?: string | undefined;
  /** Only those with this mark. */
  only?: ConversationMark | undefined;
  /** The day a follow-up due before it is late, as YYYY-MM-DD. */
  today?: string | undefined;
  /** Only those that ended from this hour of the day to before that one, by a clock ahead of UTC as `clock` says. */
  hours?: { from: number; to: number; clock: readonly { until: number | null; minutes: number }[] } | undefined;
  /** Words of a name, a number or what it was about. */
  search?: string | undefined;
}

/** A place in the merged list: rows older than `at`, and of the same moment those after `id`. */
export interface ConversationPlace {
  at: string;
  /** With `at` alone: may rows of that very moment still come? Else: those with an id below this. */
  same: 'all' | 'none' | { below: string };
}

export interface ConversationRow extends StoredCall {
  type: ConversationType;
}

export type ConversationCounts = Record<ConversationKind, number>;

/** One caller of one file: how often, and when. */
export interface CallerCount {
  contactId: string;
  calls: number;
  firstAt: string;
  lastAt: string;
  /** True when one of the calls matches the search, or there is none. */
  matches: boolean;
}

export interface CallerDetails {
  contactId: string;
  names: string[];
  number: string | null;
  listedName: string | null;
  /** The time of the call the number came from. */
  numberAt: string | null;
}

/** The reads of one receptionist's file, as the operations get them. */
export interface ConversationReads {
  page(query: PageQuery): Promise<ConversationRow[]>;
  counts(filter: ConversationFilter): Promise<ConversationCounts>;
  callers(filter: ConversationFilter): Promise<FoundCallers>;
  details(contactIds: readonly string[]): Promise<CallerDetails[]>;
  find(id: string): Promise<RecordKind[]>;
  /** What was said or noted with all these words, the newest conversation first (PANT-4255). */
  said(query: import('./find.js').SaidQuery): Promise<import('./find.js').SaidPage>;
  /** What Insights adds up, by the filters of the list. */
  figures(filter: ConversationFilter): Promise<import('./insights.js').FileFigures>;
  /** The phone calls of the filter: when each ended, and whether it was missed. */
  callTimes(filter: ConversationFilter): Promise<{ at: string; missed: boolean }[]>;
  /** When the first conversation ended that is no test; null when there is none. */
  firstAt(filter: Pick<ConversationFilter, 'line'>): Promise<string | null>;
}

export interface PageQuery extends ConversationFilter {
  kinds: readonly ConversationKind[];
  limit: number;
  after?: ConversationPlace | undefined;
}

export interface FoundCallers {
  callers: CallerCount[];
  withheld: { calls: number; lastAt: string | null };
}

const LABEL = '(select l.label from call_labels l where l.call_id = c.id)';

/** Put away with `calls.archive` (PANT-4926). */
export const ARCHIVED = 'exists (select 1 from call_labels l where l.call_id = c.id and l.archived_at is not null)';

/** `callPathOf` in SQL: a meeting dialled into by phone is a meeting. What the operator marked comes first. */
export const TYPE = `case when ${LABEL} = 'spam' then 'spam' when ${LABEL} = 'test' then 'test'
  when c.meeting_id is not null then 'meeting'
  when c.channel_id glob 'channel.phone-*' or c.channel_id glob 'phone_agent.*' then 'call'
  when c.channel_id in ('channel.console', 'channel.local') then 'test' else 'typed' end`;

const HAS_MESSAGE = 'exists (select 1 from messages m where m.call_id = c.id)';

export const KIND_TEST: Readonly<Record<ConversationKind, string>> = {
  call: `(${TYPE}) = 'call'`,
  missed: `((${TYPE}) = 'call' and c.missed is not null)`,
  message: `((${TYPE}) = 'call' and ${HAS_MESSAGE})`,
  meeting: `(${TYPE}) = 'meeting'`,
  typed: `(${TYPE}) = 'typed'`,
  test: `(${TYPE}) = 'test'`,
  spam: `(${TYPE}) = 'spam'`,
  archived: ARCHIVED,
};

/** The test for kinds of a list: an archived conversation is only in `archived`. */
export function ofKinds(kinds: readonly ConversationKind[]): string {
  const shown = kinds.filter((kind) => kind !== 'archived').map((kind) => KIND_TEST[kind]);
  const parts = shown.length === 0 ? [] : [`((${shown.join(' or ')}) and not ${ARCHIVED})`];
  if (kinds.includes('archived')) parts.push(ARCHIVED);
  return parts.length === 0 ? '0' : `(${parts.join(' or ')})`;
}

const OUTCOME = (path: string) => `json_extract(c.outcome_json, '$.${path}')`;
const ITEMS = 'select 1 from call_action_items i where i.call_id = c.id';
const RATED = (rating: string) =>
  `exists (select 1 from call_reviews r where r.call_id = c.id and r.rating = '${rating}')`;

/** Notes from before their items were rows have open ones only, until they are first read. */
const MARK_TEST: Readonly<Record<ConversationMark, string>> = {
  answered: `((${TYPE}) = 'call' and c.missed is null)`,
  put_through: `(c.outcome_kind = 'forwarded' and c.missed is null)`,
  reached: `(c.outcome_kind = 'forwarded' and c.missed is null and ${OUTCOME('reached')} = 'yes')`,
  hung_up: `(c.outcome_kind = 'ended' and c.missed is null and ${OUTCOME('why')} = 'caller_hung_up')`,
  unread: 'exists (select 1 from messages m where m.call_id = c.id and m.read_at is null)',
  booked: `exists (select 1 from booking_requests b where b.contact_id = c.contact_id and b.origin = 'caller'
    and b.state = 'booked' and b.created_at between c.started_at and c.ended_at)`,
  withheld: 'coalesce(c.number_withheld, 0) = 1',
  scored: 'exists (select 1 from call_scores s where s.call_id = c.id)',
  rated_good: RATED('good'),
  rated_needs_work: RATED('needs_work'),
  follow_up_open: `(exists (${ITEMS} and i.done_at is null) or (not exists (${ITEMS}) and exists (
    select 1 from call_notes n where n.call_id = c.id and n.state = 'written'
      and json_array_length(n.result, '$.actions') > 0)))`,
  follow_up_late: `exists (${ITEMS} and i.done_at is null and i.due < ?)`,
};

/** The test for a mark; a late follow-up is one due before `today`. */
export function marked(mark: ConversationMark, today: string | undefined): Condition {
  return { sql: MARK_TEST[mark], values: mark === 'follow_up_late' ? [today ?? ''] : [] };
}

/** The test for an hour of the day: the clock's distance from UTC changes with the season. */
function inHours({ from, to, clock }: NonNullable<ConversationFilter['hours']>): Condition {
  const values: string[] = [];
  const cases = clock.flatMap(({ until, minutes }) => {
    if (until === null) return [];
    values.push(new Date(until).toISOString(), `${minutes} minutes`);
    return ['when c.ended_at < ? then ?'];
  });
  values.push(`${clock.at(-1)?.minutes ?? 0} minutes`);
  const shift = cases.length === 0 ? '?' : `case ${cases.join(' ')} else ? end`;
  // Whole numbers from the operation's own check, so they are written in, not bound.
  return {
    sql: `cast(strftime('%H', c.ended_at, ${shift}) as integer) between ${Math.trunc(from)} and ${Math.trunc(to) - 1}`,
    values,
  };
}

const like = (text: string) => `%${text.replace(/[\\%_]/g, (mark) => `\\${mark}`)}%`;
const digitsOf = (column: string) =>
  ['+', ' ', '-', '(', ')', '.'].reduce((sql, mark) => `replace(${sql}, '${mark}', '')`, column);

export interface Condition {
  sql: string;
  values: string[];
}

/** One call against the words: names given, the listed name, what it was about, and for a number its digits. */
function matching(search: string | undefined): Condition | undefined {
  const words = search?.trim() ?? '';
  if (words === '') return undefined;
  const text = like(words);
  const tests = [
    `c.listed_name like ? escape '\\'`,
    `c.summary like ? escape '\\'`,
    `exists (select 1 from messages m where m.call_id = c.id
       and (m.caller_name like ? escape '\\' or m.summary like ? escape '\\'))`,
    `exists (select 1 from booking_requests b where b.contact_id = c.contact_id and b.origin = 'caller'
       and b.created_at between c.started_at and c.ended_at and b.attendee_name like ? escape '\\')`,
  ];
  const values = [text, text, text, text, text];
  // Three digits or more and nothing but a number's own marks. A national 0 or an international 00 in front is not
  // part of the stored number.
  const digits = words.replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length >= 3 && /^[\d+ ().-]+$/.test(words)) {
    tests.push(
      `${digitsOf('c.caller_number')} like ?`,
      `exists (select 1 from messages m where m.call_id = c.id and ${digitsOf('m.callback_number')} like ?)`,
    );
    values.push(`%${digits}%`, `%${digits}%`);
  }
  return { sql: `(${tests.map((test) => `coalesce(${test}, 0)`).join(' or ')})`, values };
}

/** The filter without its words. */
export function within({ line, since, until, only, today, hours }: ConversationFilter): Condition {
  const tests: string[] = [];
  const values: string[] = [];
  for (const [test, value] of [
    ['c.line_id = ?', line],
    ['c.ended_at >= ?', since],
    ['c.ended_at < ?', until],
  ] as const) {
    if (value === undefined) continue;
    tests.push(test);
    values.push(value);
  }
  for (const part of [only && marked(only, today), hours && inHours(hours)]) {
    if (!part) continue;
    tests.push(part.sql);
    values.push(...part.values);
  }
  return { sql: tests.length === 0 ? '1' : tests.join(' and '), values };
}

function filtered(filter: ConversationFilter): Condition {
  const base = within(filter);
  const words = matching(filter.search);
  return words === undefined
    ? base
    : { sql: `${base.sql} and ${words.sql}`, values: [...base.values, ...words.values] };
}

/** Up to `limit` conversations of `kinds`, newest first, after `place`. */
export async function conversationPage(store: Store, query: PageQuery): Promise<ConversationRow[]> {
  const { sql, values } = filtered(query);
  const tests = [sql, ofKinds(query.kinds)];
  const params: unknown[] = [...values];
  const { after } = query;
  if (after !== undefined) {
    if (after.same === 'all') tests.push('c.ended_at <= ?');
    else if (after.same === 'none') tests.push('c.ended_at < ?');
    else tests.push('c.ended_at <= ? and (c.ended_at < ? or c.id < ?)');
    params.push(after.at);
    if (typeof after.same === 'object') params.push(after.at, after.same.below);
  }
  const rows = await store.all<CallRow & { type: ConversationType }>(
    `${CALL_SELECT.replace(' from calls c', `, ${TYPE} as type from calls c`)}
      where ${tests.join(' and ')} order by c.ended_at desc, c.id desc limit ?`,
    [...params, query.limit],
  );
  return rows.map((row) => ({ ...toStoredCall(row), type: row.type }));
}

/** How many conversations of each kind the filter leaves; `missed` and `message` are parts of `call`. */
export async function countConversations(store: Store, filter: ConversationFilter): Promise<ConversationCounts> {
  const { sql, values } = filtered(filter);
  const row = await store.get<ConversationCounts>(
    `select ${CONVERSATION_KINDS.map((kind) => `coalesce(sum(${ofKinds([kind])}), 0) as ${kind}`).join(', ')}
       from calls c where ${sql}`,
    values,
  );
  return row ?? { call: 0, missed: 0, message: 0, meeting: 0, typed: 0, test: 0, spam: 0, archived: 0 };
}

/**
 * Everyone who called within the filter, and the calls with a withheld number, which are nobody in particular. All the
 * callers are given, each with whether the words match, since the person's match may be in another receptionist's file.
 */
export async function listCallers(store: Store, filter: ConversationFilter): Promise<FoundCallers> {
  const base = within(filter);
  const words = matching(filter.search);
  const callers = await store.all<{ contact_id: string; n: number; first_at: string; last_at: string; hit: 0 | 1 }>(
    `select c.contact_id, count(*) as n, min(c.ended_at) as first_at, max(c.ended_at) as last_at,
         ${words === undefined ? '1' : `max(${words.sql})`} as hit
       from calls c where ${KIND_TEST.call} and coalesce(c.number_withheld, 0) = 0 and ${base.sql}
      group by c.contact_id`,
    [...(words?.values ?? []), ...base.values],
  );
  const all = filtered(filter);
  const withheld = await store.get<{ n: number; last_at: string | null }>(
    `select count(*) as n, max(c.ended_at) as last_at from calls c
      where ${KIND_TEST.call} and c.number_withheld = 1 and ${all.sql}`,
    all.values,
  );
  return {
    callers: callers.map((row) => ({
      contactId: row.contact_id,
      calls: row.n,
      firstAt: row.first_at,
      lastAt: row.last_at,
      matches: row.hit === 1,
    })),
    withheld: { calls: withheld?.n ?? 0, lastAt: withheld?.last_at ?? null },
  };
}

/** The names given and the number last seen of these contacts, newest first. */
export async function callerDetails(store: Store, contactIds: readonly string[]): Promise<CallerDetails[]> {
  const ids = JSON.stringify(contactIds);
  const numbers = await store.all<{
    contact_id: string;
    caller_number: string | null;
    listed_name: string | null;
    ended_at: string;
  }>(
    `select contact_id, caller_number, listed_name, ended_at from calls
      where (caller_number is not null or listed_name is not null)
        and contact_id in (select value from json_each(?)) order by ended_at desc, id desc`,
    [ids],
  );
  const names = await store.all<{ contact_id: string; name: string }>(
    `select contact_id, name from (
       select contact_id, caller_name as name, created_at from messages
       union all
       select contact_id, attendee_name, created_at from booking_requests where origin = 'caller')
      where trim(coalesce(name, '')) <> '' and contact_id in (select value from json_each(?)) order by created_at desc`,
    [ids],
  );
  return contactIds.map((contactId) => {
    const own = numbers.filter((row) => row.contact_id === contactId);
    const numbered = own.find((row) => row.caller_number !== null);
    return {
      contactId,
      names: [...new Set(names.filter((row) => row.contact_id === contactId).map(({ name }) => name.trim()))],
      number: numbered?.caller_number ?? null,
      numberAt: numbered?.ended_at ?? null,
      listedName: own.find((row) => row.listed_name !== null)?.listed_name ?? null,
    };
  });
}

/** Which kinds of record of this file have the id. */
export async function findRecord(store: Store, id: string): Promise<RecordKind[]> {
  const row = await store.get<Record<RecordKind, 0 | 1>>(
    `select exists (select 1 from calls where id = ?) as conversation,
       exists (select 1 from messages where id = ?) as message,
       exists (select 1 from meetings where id = ?) as meeting,
       exists (select 1 from booking_requests where id = ?) as booking,
       exists (select 1 from inbound_threads where session_id = ?) as thread`,
    [id, id, id, id, id],
  );
  return RECORD_KINDS.filter((kind) => row?.[kind] === 1);
}
