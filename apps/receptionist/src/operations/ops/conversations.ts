// Conversations across receptionists (PANT-3747), on the CLI, the operator API and MCP alike (D27):
//
//   conversations.list    one page of what every receptionist talked about, newest first, with counts by type
//   conversations.people  everyone who called, each once per company, and the calls with a withheld number
//   conversations.search  the lines of transcripts and notes that hold the words, newest conversation first (PANT-4255)
//   conversations.find    which receptionist holds a conversation, message, meeting, booking or thread id
//
// No `slugArg` stands guard here, so each reads the receptionists the caller may reach and no other; one that is out
// of reach is refused in the words used for one that does not exist (D10). Every file is read by itself and the pages
// are merged in memory. A person is never joined across two companies (D58, D157): the brand is the company.
import { z } from 'zod';
import { isTimeZone, localDay, zoneStretches } from '../../brief/clock.js';
import {
  CONVERSATION_KINDS,
  CONVERSATION_MARKS,
  CONVERSATION_TYPES,
  type ConversationFilter,
  type ConversationMark,
  type ConversationPlace,
  type ConversationReads,
  type ConversationRow,
  LISTED_KINDS,
  RECORD_KINDS,
} from '../../calls/conversations.js';
import { SAID_KINDS, type SaidLine } from '../../calls/find.js';
import { untrusted } from '../../control/untrusted.js';
import { machineTimeZone } from '../../meetings/chat/time.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { mayReach, maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { callerFields, callerView, callFields, callView } from './calls.js';
import { slugField } from './fields.js';
import { callerText, listedText, numberText, recordIdField } from './records.js';

/** For the words of the commands, which import no store. */
export { CONVERSATION_MARKS };

export interface Reached {
  slug: Slug;
  brand: string;
}

/** The receptionists asked for, or all in reach. */
export async function reached(ctx: OperationContext, wanted: readonly string[] | undefined): Promise<Reached[]> {
  const rows = (await ctx.services.listReceptionists(ctx.home)).filter((row) => mayReach(ctx, row.slug));
  if (wanted === undefined) return rows;
  return [...new Set(wanted)].map((slug) => {
    const row = rows.find((one) => one.slug === slug);
    if (row === undefined) {
      throw new OperationError(`There is no receptionist ${slug}; check cardea receptionist list.`);
    }
    return row;
  });
}

/** Reads each file; one that cannot be read is named and leaves the others. */
export async function readEach<T>(
  ctx: OperationContext,
  from: readonly Reached[],
  read: (reads: ConversationReads, one: Reached) => Promise<T>,
): Promise<{ found: { one: Reached; value: T }[]; notRead: string[] }> {
  const all = await Promise.all(
    from.map(async (one) => {
      try {
        const reads = (await ctx.services.callRecords(ctx.home, one.slug)).conversations;
        return reads === undefined ? { one } : { one, value: await read(reads, one) };
      } catch {
        return { one };
      }
    }),
  );
  return {
    found: all.flatMap((result) => ('value' in result ? [{ one: result.one, value: result.value as T }] : [])),
    notRead: all.flatMap((result) => ('value' in result ? [] : [result.one.slug])),
  };
}

const CURSOR_MAX = 1_000;
const encodeCursor = (parts: readonly string[]) => Buffer.from(JSON.stringify(parts), 'utf8').toString('base64url');

function decodeCursor(cursor: string | undefined, of: string): [string, string, string] | undefined {
  if (cursor === undefined) return undefined;
  try {
    const parts: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parts) && parts.length === 3 && parts.every((part) => typeof part === 'string')) {
      return parts as [string, string, string];
    }
  } catch {
    // Refused below.
  }
  throw new RefusedOperationError(`That page cursor is not one ${of} handed out.`);
}

const descending = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

/** Whose, which line and when: what the lists and the figures of Insights are narrowed by alike. */
export const scopeInput = {
  /** Only these receptionists; left out, every one this caller may reach. */
  slugs: z.array(slugField).min(1).max(200).optional(),
  /** Only calls to this phone line, by the `id` of `numbers.list`. */
  line: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'not a line id; copy the id from numbers.list')
    .optional(),
  /** Conversations that ended at this time or later, and before that one. */
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
  /** The clock that hours and days are read by, as an IANA name; left out, that of the computer Cardea runs on. */
  time_zone: z.string().refine(isTimeZone, 'not a time zone name such as Europe/Amsterdam').optional(),
};

const narrowInput = {
  ...scopeInput,
  /** Only those with this mark: what came of the conversation, or was made of it since. */
  only: z.enum(CONVERSATION_MARKS).optional(),
  /** Only those that ended from this hour of the day (0 to 23), and before that one (1 to 24), whatever the day. */
  from_hour: z.coerce.number().int().min(0).max(23).optional(),
  to_hour: z.coerce.number().int().min(1).max(24).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** The `next` of the page before. */
  cursor: z.string().max(CURSOR_MAX).optional(),
};

const filterInput = { ...narrowInput, search: z.string().trim().min(1).max(200).optional() };

const iso = (time: string | undefined) => (time === undefined ? undefined : new Date(time).toISOString());
/** Nothing was stored before this; how far back a clock's changes are looked up. */
const EARLIEST = Date.UTC(2020, 0, 1);

export function filterOf(input: {
  line?: string | undefined;
  since?: string | undefined;
  until?: string | undefined;
  time_zone?: string | undefined;
  only?: ConversationMark | undefined;
  from_hour?: number | undefined;
  to_hour?: number | undefined;
  search?: string | undefined;
}): ConversationFilter {
  const { line, only, search, from_hour, to_hour } = input;
  const zone = input.time_zone ?? machineTimeZone();
  const now = Date.now();
  const [since, until] = [iso(input.since), iso(input.until)];
  const [from, to] = [from_hour ?? 0, to_hour ?? 24];
  if (from >= to) throw new OperationError('The hour to stop before must be later than the hour to start from.');
  const start = since === undefined ? EARLIEST : Date.parse(since);
  const end = until === undefined ? now : Date.parse(until);
  return {
    line,
    since,
    until,
    search,
    only,
    ...(only === 'follow_up_late' ? { today: localDay(now, zone) } : {}),
    ...(from > 0 || to < 24 ? { hours: { from, to, clock: zoneStretches(start, end, zone) } } : {}),
  };
}

const listInput = z.strictObject({
  ...filterInput,
  /**
   * `missed` and `message` are parts of `call`. Left out: everything but the operator's own tests, spam and what was
   * archived. An archived conversation is in `archived` only (PANT-4926).
   */
  types: z.array(z.enum(CONVERSATION_KINDS)).min(1).max(CONVERSATION_KINDS.length).optional(),
});

export const count = z.number().int().nonnegative();
export const notReadField = z.array(z.string());

const listOutput = z.strictObject({
  conversations: z.array(
    z.strictObject({
      receptionist: z.string(),
      type: z.enum(CONVERSATION_TYPES),
      /** The assistant that answered, by id; null when none was stored. */
      assistant: z.string().nullable(),
      ...callFields,
      ...callerFields,
    }),
  ),
  /**
   * What the same filter finds of each type, whatever `types` asks for; `all` leaves out the tests and spam. Every
   * count but `archived` leaves out what was archived.
   */
  counts: z.strictObject({
    all: count,
    call: count,
    missed: count,
    message: count,
    meeting: count,
    typed: count,
    test: count,
    spam: count,
    archived: count,
  }),
  /** The cursor of the next, older page; null when this page holds the last one. */
  next: z.string().nullable(),
  /** Receptionists whose conversations could not be read now; they are in no row and no count. */
  not_read: notReadField,
  /** True when names, numbers and texts were left out for want of `read_sensitive`. */
  sensitive_withheld: z.boolean(),
});

/** Where the page of one receptionist starts: the merged list goes by time, then receptionist, then id. */
function placeOf(slug: string, after: [string, string, string] | undefined): ConversationPlace | undefined {
  if (after === undefined) return undefined;
  const [at, last, id] = after;
  return { at, same: slug === last ? { below: id } : slug > last ? 'all' : 'none' };
}

export const conversationsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'conversations.list',
  description:
    'List the conversations of every receptionist the caller may reach, newest first, or of those named: phone calls, meetings, typed conversations and, when asked for, tests, spam and what was archived. Narrow by type (missed and message are parts of call), by what came of it (only), phone line, time, hours of the day and words; page with next. Each row names its receptionist and assistant. Names, numbers, what it was about and the search need read_sensitive. not_read names a receptionist whose conversations could not be read.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  outputByteCap: 1024 * 1024,
  async handler(ctx, input) {
    const sensitive = maySeeSensitive(ctx);
    // A count that moves with the words would tell a name or a number to somebody who may not read it.
    if (input.search !== undefined && !sensitive) {
      throw new OperationError('Searching conversations needs the read_sensitive scope.');
    }
    const after = decodeCursor(input.cursor, 'conversations.list');
    const from = await reached(ctx, input.slugs);
    const filter = filterOf(input);
    const { found, notRead } = await readEach(ctx, from, async (reads, { slug }) => ({
      rows: await reads.page({
        ...filter,
        kinds: input.types ?? LISTED_KINDS,
        // One more than a page, so the last page says that it is.
        limit: input.limit + 1,
        after: placeOf(slug, after),
      }),
      counts: await reads.counts(filter),
    }));
    const counts = { all: 0, call: 0, missed: 0, message: 0, meeting: 0, typed: 0, test: 0, spam: 0, archived: 0 };
    const rows: { slug: string; row: ConversationRow }[] = [];
    for (const { one, value } of found) {
      for (const kind of CONVERSATION_KINDS) counts[kind] += value.counts[kind];
      for (const row of value.rows) rows.push({ slug: one.slug, row });
    }
    for (const kind of LISTED_KINDS) counts.all += counts[kind];
    rows.sort(
      (a, b) =>
        descending(a.row.endedAt, b.row.endedAt) || descending(b.slug, a.slug) || descending(a.row.id, b.row.id),
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      conversations: page.map(({ slug, row }) => ({
        receptionist: slug,
        type: row.type,
        assistant: row.assistant ?? null,
        ...callView(row),
        ...callerView(row, sensitive),
      })),
      counts,
      next: rows.length > page.length && last ? encodeCursor([last.row.endedAt, last.slug, last.row.id]) : null,
      not_read: notRead,
      sensitive_withheld: !sensitive,
    };
  },
};

const peopleInput = z.strictObject(filterInput);

const peopleOutput = z.strictObject({
  people: z.array(
    z.strictObject({
      contact_id: z.string(),
      /** The company they called, as its receptionists carry it. */
      company: untrusted(z.string(), { source: 'operator' }),
      /** The names they gave, newest first; empty when they gave none. */
      names: z.array(z.strictObject({ name: callerText() })),
      /** The number they last called from; null for calls from before numbers were kept, or past their period. */
      caller_number: numberText(),
      listed_as: listedText(),
      calls: z.number().int().positive(),
      first_at: z.string(),
      last_at: z.string(),
      /** Who they reached, the last one first. */
      receptionists: z.array(z.string()),
    }),
  ),
  /** How many people, over all pages. */
  total: count,
  /** Calls with a withheld number: nobody can tell whether they are one person, so they are none. */
  withheld: z.strictObject({ calls: count, last_at: z.string().nullable() }),
  next: z.string().nullable(),
  not_read: notReadField,
});

/** Capitals and spacing do not make it another company; any other difference does. */
export const companyKey = (brand: string) => brand.trim().replace(/\s+/g, ' ').toLowerCase();
/** The most names of one person that are listed; a shared phone can be many people. */
const MAX_NAMES = 5;

interface Person {
  contactId: string;
  company: string;
  brand: string;
  calls: number;
  firstAt: string;
  lastAt: string;
  matches: boolean;
  seen: { slug: Slug; brand: string; lastAt: string }[];
}

export const conversationsPeopleOperation: Operation<typeof peopleInput, typeof peopleOutput> = {
  name: 'conversations.people',
  description:
    'List everyone who called, each person once per company, newest first: the names they gave, their number, how many calls, the first and last time and which receptionists they reached. Over every receptionist the caller may reach, or those named; narrow by phone line, time and words. Calls with a withheld number are a count, not people. Requires read_sensitive.',
  input: peopleInput,
  output: peopleOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read_sensitive'],
  mutates: false,
  outputByteCap: 1024 * 1024,
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor, 'conversations.people');
    const from = await reached(ctx, input.slugs);
    const filter = filterOf(input);
    const { found, notRead } = await readEach(ctx, from, (reads) => reads.callers(filter));
    const people = new Map<string, Person>();
    const withheld: { calls: number; last_at: string | null } = { calls: 0, last_at: null };
    for (const { one, value } of found) {
      withheld.calls += value.withheld.calls;
      if ((value.withheld.lastAt ?? '') > (withheld.last_at ?? '')) withheld.last_at = value.withheld.lastAt;
      const company = companyKey(one.brand);
      for (const caller of value.callers) {
        const key = JSON.stringify([company, caller.contactId]);
        const seen = { ...one, lastAt: caller.lastAt };
        const known = people.get(key);
        if (known === undefined) {
          people.set(key, { ...caller, company, brand: one.brand, seen: [seen] });
          continue;
        }
        known.calls += caller.calls;
        if (caller.firstAt < known.firstAt) known.firstAt = caller.firstAt;
        if (caller.lastAt > known.lastAt) known.lastAt = caller.lastAt;
        known.matches ||= caller.matches;
        known.seen.push(seen);
      }
    }
    const order = (a: readonly [string, string, string], b: readonly [string, string, string]) =>
      descending(a[0], b[0]) || descending(b[1], a[1]) || descending(b[2], a[2]);
    const keyOf = (person: Person) => [person.lastAt, person.contactId, person.company] as const;
    const all = [...people.values()].filter((person) => person.matches).sort((a, b) => order(keyOf(a), keyOf(b)));
    const rest = after === undefined ? all : all.filter((person) => order(after, keyOf(person)) < 0);
    const page = rest.slice(0, input.limit);
    // Names and numbers only for who is shown, from the files that person is in.
    const details = await readEach(
      ctx,
      from.filter((one) => page.some((person) => person.seen.some((seen) => seen.slug === one.slug))),
      (reads, one) =>
        reads.details(
          page.filter((person) => person.seen.some((seen) => seen.slug === one.slug)).map((person) => person.contactId),
        ),
    );
    const last = page.at(-1);
    return {
      people: page.map((person) => {
        const seen = person.seen.sort((a, b) => descending(a.lastAt, b.lastAt) || descending(b.slug, a.slug));
        const own = seen.flatMap(({ slug }) =>
          details.found
            .filter(({ one }) => one.slug === slug)
            .flatMap(({ value }) => value.filter((detail) => detail.contactId === person.contactId)),
        );
        const numbered = [...own].sort((a, b) => descending(a.numberAt ?? '', b.numberAt ?? ''))[0];
        return {
          contact_id: person.contactId,
          company: person.brand,
          names: [...new Set(own.flatMap(({ names }) => names))].slice(0, MAX_NAMES).map((name) => ({ name })),
          caller_number: numbered?.number ?? null,
          listed_as: own.find(({ listedName }) => listedName !== null)?.listedName ?? null,
          calls: person.calls,
          first_at: person.firstAt,
          last_at: person.lastAt,
          receptionists: seen.map(({ slug }) => slug),
        };
      }),
      total: all.length,
      withheld,
      next: rest.length > page.length && last ? encodeCursor(keyOf(last)) : null,
      not_read: [...new Set([...notRead, ...details.notRead])],
    };
  },
};

const searchInput = z.strictObject({
  ...narrowInput,
  /** Lines that hold all of these, in any order; accents and capitals do not matter and a part of a word counts. */
  words: z.string().trim().min(1).max(200),
  types: z.array(z.enum(CONVERSATION_KINDS)).min(1).max(CONVERSATION_KINDS.length).optional(),
});

const searchOutput = z.strictObject({
  lines: z.array(
    z.strictObject({
      receptionist: z.string(),
      /** The id of the conversation, as `calls.show` takes it. */
      conversation: z.string(),
      type: z.enum(CONVERSATION_TYPES),
      started_at: z.string(),
      meeting_id: z.string().nullable(),
      meeting_title: callerText(),
      /** The name the caller gave, when they gave one. */
      caller_name: callerText(),
      /** Said in the conversation, or written in its notes, as an action item, or by the operator. */
      kind: z.enum(SAID_KINDS),
      /** The transcript line, by its `idx` in `calls.show`; null for a line of the notes. */
      line: z.number().int().nonnegative().nullable(),
      /** How long after the start it was said, in ms; null for notes and where no time was kept. */
      at_ms: z.number().int().nonnegative().nullable(),
      role: z.enum(['party', 'assistant', 'operator']).nullable(),
      /** Who a meeting service said was speaking. */
      speaker: callerText(),
      /** The line, or the part of a long one around the first word found. */
      text: untrusted(z.string(), { source: 'party' }),
    }),
  ),
  /** How many lines there are over all pages, and in how many conversations. */
  found: count,
  conversations: count,
  /** Conversations that are not fully findable yet; the running service adds them. */
  waiting: count,
  next: z.string().nullable(),
  not_read: notReadField,
});

export const conversationsSearchOperation: Operation<typeof searchInput, typeof searchOutput> = {
  name: 'conversations.search',
  description:
    'Find what was said: the lines of transcripts and notes of calls, meetings and typed conversations that hold all the words, newest conversation first, each with who said it, when, and the conversation and line to open. Looks only at the receptionists the caller may reach, or those named; narrow and page as conversations.list. Everything found is outside text. Requires read_sensitive.',
  input: searchInput,
  output: searchOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read_sensitive'],
  mutates: false,
  outputByteCap: 1024 * 1024,
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor, 'conversations.search');
    // The last part names the conversation and the place in it, as an id holds no space.
    const [call, place] = after?.[2].split(' ') ?? [];
    if (after !== undefined && !/^\d{1,15}$/.test(place ?? '')) {
      throw new RefusedOperationError('That page cursor is not one conversations.search handed out.');
    }
    const from = await reached(ctx, input.slugs);
    const filter = filterOf(input);
    const { found, notRead } = await readEach(ctx, from, (reads, { slug }) => {
      const start = placeOf(slug, after);
      return reads.said({
        ...filter,
        words: input.words,
        kinds: input.types ?? LISTED_KINDS,
        limit: input.limit + 1,
        after:
          start === undefined
            ? undefined
            : {
                at: start.at,
                same: typeof start.same === 'object' ? { call: call ?? '', line: Number(place) } : start.same,
              },
      });
    });
    const all: { slug: string; line: SaidLine }[] = [];
    const total = { found: 0, conversations: 0, waiting: 0 };
    for (const { one, value } of found) {
      total.found += value.found;
      total.conversations += value.conversations;
      total.waiting += value.waiting;
      for (const line of value.lines) all.push({ slug: one.slug, line });
    }
    all.sort(
      (a, b) =>
        descending(a.line.endedAt, b.line.endedAt) ||
        descending(b.slug, a.slug) ||
        descending(a.line.callId, b.line.callId) ||
        a.line.place - b.line.place,
    );
    const page = all.slice(0, input.limit);
    const last = page.at(-1);
    return {
      lines: page.map(({ slug, line }) => ({
        receptionist: slug,
        conversation: line.callId,
        type: line.type,
        started_at: line.startedAt,
        meeting_id: line.meetingId,
        meeting_title: line.meetingTitle,
        caller_name: line.callerName,
        kind: line.kind,
        line: line.turn,
        at_ms: line.atMs,
        role: line.role,
        speaker: line.speaker,
        text: line.text,
      })),
      ...total,
      next:
        all.length > page.length && last
          ? encodeCursor([last.line.endedAt, last.slug, `${last.line.callId} ${last.line.place}`])
          : null,
      not_read: notRead,
    };
  },
};

const findInput = z.strictObject({ id: recordIdField });
const findOutput = z.strictObject({
  /** Usually one; empty when no receptionist in reach has it. */
  held_by: z.array(z.strictObject({ receptionist: z.string(), kind: z.enum(RECORD_KINDS) })),
  not_read: notReadField,
});

export const conversationsFindOperation: Operation<typeof findInput, typeof findOutput> = {
  name: 'conversations.find',
  description:
    'Say which receptionist holds a conversation, message, meeting, booking or mail thread, by its id. Looks only at the receptionists the caller may reach; held_by is empty when none of them has it.',
  input: findInput,
  output: findOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { id }) {
    const { found, notRead } = await readEach(ctx, await reached(ctx, undefined), (reads) => reads.find(id));
    return {
      held_by: found.flatMap(({ one, value }) => value.map((kind) => ({ receptionist: one.slug, kind }))),
      not_read: notRead,
    };
  },
};

export const CONVERSATIONS_OPERATIONS = [
  conversationsListOperation,
  conversationsPeopleOperation,
  conversationsFindOperation,
  conversationsSearchOperation,
];
