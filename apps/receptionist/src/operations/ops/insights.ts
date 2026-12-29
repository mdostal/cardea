// `insights.show` (PANT-3892), on the CLI, the operator API and MCP alike (D27): what each receptionist did in a
// period, in figures, with the period before it, the calls day by day and by the hour. Every figure is a filter of
// `conversations.list` (`calls/insights.ts` says which), so the list behind a number holds that many. As there, only
// the receptionists the caller may reach are read, and people are never joined across two companies (D58). It holds
// counts and times and no word, name or number of a caller, so `read` is enough. What nothing records, or what is not
// counted yet, is named in `not_counted` and never given as 0.
import { z } from 'zod';
import { COMPARE_MIN_CALLS } from '../../assistants/compare.js';
import { hourAt, localDay, shiftDay, wallInstant, zoneStretches } from '../../brief/clock.js';
import type { ConversationFilter, ConversationReads, FoundCallers } from '../../calls/conversations.js';
import { FIGURE_NAMES, type Figure, type FileFigures } from '../../calls/insights.js';
import { machineTimeZone } from '../../meetings/chat/time.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import {
  companyKey,
  count,
  filterOf,
  notReadField,
  type Reached,
  reached,
  readEach,
  scopeInput,
} from './conversations.js';

/** What a person may look for here and not find: no store, or no filter of `conversations.list` for it yet. */
export const NOT_COUNTED = [
  'mail',
  'linkedin',
  'bookings_elsewhere',
  'meetings_not_joined',
  'callback_time',
  'came_back',
  'worth',
  'phone_tests',
] as const;

const showInput = z.strictObject(scopeInput);

const figures = z.strictObject({
  ...(Object.fromEntries(FIGURE_NAMES.map((name) => [name, count])) as Record<Figure, typeof count>),
  /** Callers with a number, each once per company: the total of `conversations.people`. */
  people: count,
  /** How long the conversations took together. */
  talked_seconds: count,
  /** The average score (0 to 100) of the scored conversations; null while fewer than `min_scored` are. */
  score: z.number().int().nullable(),
});
type Figures = z.infer<typeof figures>;

const counted = { answered: count, missed: count };

const showOutput = z.strictObject({
  /** `since` is null for everything up to `until`; `first_at` is when the first conversation of all ended. */
  period: z.strictObject({
    since: z.string().nullable(),
    until: z.string(),
    time_zone: z.string(),
    first_at: z.string().nullable(),
  }),
  /** The same days before, up to the same time of day; null without `since`, or when nothing was kept then. */
  before: z.strictObject({ since: z.string(), until: z.string() }).nullable(),
  receptionists: z.array(z.strictObject({ receptionist: z.string(), figures, before: figures.nullable() })),
  /** All of them together; a person who reached two of one company is one. */
  total: z.strictObject({ figures, before: figures.nullable() }),
  /** The phone calls in time order, a step for each day, seven days or month, also the empty ones. */
  over_time: z.strictObject({
    step: z.enum(['day', 'week', 'month']),
    parts: z.array(z.strictObject({ since: z.string(), until: z.string(), ...counted })),
  }),
  /** The phone calls by the hour of the day they ended, two hours together. */
  by_hour: z.array(z.strictObject({ from_hour: count, to_hour: count, ...counted })),
  min_scored: count,
  not_counted: z.array(z.enum(NOT_COUNTED)),
  /** Receptionists whose conversations could not be read now; they are in no figure. */
  not_read: notReadField,
});

interface Part {
  one: Reached;
  figures: FileFigures;
  callers: FoundCallers['callers'];
}

function add(parts: readonly Part[]): Figures {
  const sum = (of: (part: Part) => number) => parts.reduce((total, part) => total + of(part), 0);
  const counts = Object.fromEntries(FIGURE_NAMES.map((name) => [name, sum((part) => part.figures.counts[name])]));
  const people = new Set(
    parts.flatMap(({ one, callers }) =>
      callers.map(({ contactId }) => JSON.stringify([companyKey(one.brand), contactId])),
    ),
  );
  const { scored } = counts as Record<Figure, number>;
  return {
    ...(counts as Record<Figure, number>),
    people: people.size,
    talked_seconds: sum((part) => part.figures.seconds),
    score: (scored ?? 0) < COMPARE_MIN_CALLS ? null : Math.round(sum((part) => part.figures.scoreSum) / (scored ?? 1)),
  };
}

const part = async (reads: ConversationReads, one: Reached, filter: ConversationFilter): Promise<Part> => ({
  one,
  figures: await reads.figures(filter),
  callers: (await reads.callers(filter)).callers,
});

const DAY = 86_400_000;
const iso = (at: number) => new Date(at).toISOString();
const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** The steps from `since` to `until`, each from one midnight of the zone to another; the first and last may be cut. */
function stepsOf(since: number, until: number, zone: string) {
  const first = localDay(since, zone);
  const days = daysFrom(first, localDay(until - 1, zone)) + 1;
  const step = days <= 31 ? ('day' as const) : days <= 26 * 7 ? ('week' as const) : ('month' as const);
  const nextOf = (day: string) =>
    step === 'month'
      ? `${shiftDay(`${day.slice(0, 7)}-01`, 32).slice(0, 7)}-01`
      : shiftDay(day, step === 'day' ? 1 : 7);
  const parts: { since: string; until: string; answered: number; missed: number }[] = [];
  let at = since;
  for (let day = nextOf(first); at < until; day = nextOf(day)) {
    const end = Math.min(until, wallInstant(day, '00:00', zone));
    parts.push({ since: iso(at), until: iso(end), answered: 0, missed: 0 });
    at = end;
  }
  return { step, parts };
}

export const insightsShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'insights.show',
  description: `Show what each receptionist did, in figures, for every receptionist the caller may reach or those named, and together: conversations, calls, answered, missed, people, put through, messages, booked, meetings, time talked, follow-ups, ratings and the average score (from ${COMPARE_MIN_CALLS} scored conversations on). Narrow by phone line and time; before has the same days before. Also the calls over time and by hour of the day. Each count is a conversations.list with the same line and time and that figure's types and only. Tests are left out; not_counted names what is not in here.`,
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, input) {
    const now = Date.now();
    const zone = input.time_zone ?? machineTimeZone();
    const from = await reached(ctx, input.slugs);
    // The day decides which follow-ups are late, in the period before too.
    const filter = { ...filterOf(input), today: localDay(now, zone) };
    const since = filter.since === undefined ? undefined : Date.parse(filter.since);
    const until = Math.min(now, filter.until === undefined ? now : Date.parse(filter.until));
    if (since !== undefined && filter.until !== undefined && since >= Date.parse(filter.until)) {
      throw new RefusedOperationError('The time to stop before must be later than the time to start from.');
    }
    const clock = zoneStretches(Math.min(Date.UTC(2020, 0, 1), until), until, zone);
    /** The same time of day, `days` days earlier by the clock of the zone. */
    const earlier = (at: number, days: number) => {
      const minutes = (time: number) => clock.find((one) => one.until === null || time < one.until)?.minutes ?? 0;
      const moved = at - days * DAY;
      return moved + (minutes(at) - minutes(moved)) * 60_000;
    };
    const days = since === undefined ? 0 : daysFrom(localDay(since, zone), localDay(until - 1, zone)) + 1;
    const past =
      since === undefined || since >= until
        ? null
        : { since: iso(earlier(since, days)), until: iso(earlier(until, days)) };

    const { found, notRead } = await readEach(ctx, from, async (reads, one) => ({
      part: await part(reads, one, filter),
      before: past === null ? null : await part(reads, one, { ...filter, ...past }),
      times: await reads.callTimes(filter),
      firstAt: await reads.firstAt({ line: filter.line }),
    }));
    const firstAt = found.reduce<string | null>(
      (first, { value }) =>
        value.firstAt !== null && (first === null || value.firstAt < first) ? value.firstAt : first,
      null,
    );
    const before = past !== null && firstAt !== null && firstAt < past.until ? past : null;

    const times = found.flatMap(({ value }) => value.times).map(({ at, missed }) => ({ at: Date.parse(at), missed }));
    const long = since === undefined || until - since > 31 * DAY;
    const opened = firstAt === null ? undefined : wallInstant(localDay(Date.parse(firstAt), zone), '00:00', zone);
    // Over a long time the empty steps before the first conversation say nothing.
    const start = long ? (opened === undefined ? undefined : Math.max(opened, since ?? opened)) : since;
    const over_time =
      start === undefined || start >= until ? { step: 'day' as const, parts: [] } : stepsOf(start, until, zone);
    const by_hour = Array.from({ length: 12 }, (_, n) => ({
      from_hour: n * 2,
      to_hour: n * 2 + 2,
      answered: 0,
      missed: 0,
    }));
    const ends = over_time.parts.map((one) => Date.parse(one.until));
    for (const { at, missed } of times) {
      const kind = missed ? 'missed' : 'answered';
      const hour = by_hour[Math.floor(hourAt(at, clock) / 2)];
      if (hour) hour[kind] += 1;
      const step = over_time.parts[ends.findIndex((end) => at < end)];
      if (step) step[kind] += 1;
    }
    const past_ = found.flatMap(({ value }) => (value.before === null ? [] : [value.before]));
    return {
      period: { since: filter.since ?? null, until: iso(until), time_zone: zone, first_at: firstAt },
      before,
      receptionists: found.map(({ one, value }) => ({
        receptionist: one.slug,
        figures: add([value.part]),
        before: before === null || value.before === null ? null : add([value.before]),
      })),
      total: { figures: add(found.map(({ value }) => value.part)), before: before === null ? null : add(past_) },
      over_time,
      by_hour,
      min_scored: COMPARE_MIN_CALLS,
      not_counted: [...NOT_COUNTED],
      not_read: notRead,
    };
  },
};
