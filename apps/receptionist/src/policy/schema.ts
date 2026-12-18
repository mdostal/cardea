// The calendar policy (S13.5, PANT-2938, D6, D7, D10): one receptionist's scheduling rules, imported
// from the operator's own file with `cardea policy import` and kept in the receptionist's directory.
//
// What it holds: the operator's time zone, hard blocks per weekday (never offered), approval-only
// windows (offered only after the operator says yes), the booking tiers (`outsiders`, `clients`,
// `insiders`: each a list of knowledge-level ids and an optional static booking page), the size of
// the segments to offer, the fallbacks in order, and the minimum lead days of a screener call.
//
// The policy is operator data. It is never put into a prompt beyond the one booking link a draft to
// a recipient may carry, and the reasons written beside blocks never leave the operator's surfaces.
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { levelId } from '../knowledge/catalogue.js';

/** The booking tiers, lowest first: a link of a later tier is never given to a recipient of an earlier one. */
export const BOOKING_TIERS = ['outsiders', 'clients', 'insiders'] as const;
export type BookingTier = (typeof BOOKING_TIERS)[number];

/** The rank of a tier: higher means more access. */
export const tierRank = (tier: BookingTier): number => BOOKING_TIERS.indexOf(tier);

/** What to offer, in the policy's order, when no ordinary window fits both sides. */
export const POLICY_FALLBACKS = ['evening_window', 'async_video', 'screener_call'] as const;
export type PolicyFallback = (typeof POLICY_FALLBACKS)[number];

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** The largest policy file `policy import` reads, in bytes. */
export const POLICY_FILE_MAX_BYTES = 64 * 1024;
export const POLICY_WINDOWS_MAX = 50;
export const POLICY_OTHER_LINKS_MAX = 10;
export const POLICY_REASON_MAX = 200;
export const SEGMENT_MINUTES_DEFAULT = 60;
export const SCREENER_LEAD_DAYS_DEFAULT = 7;

const SINGLE_LINE = /^[^\p{Cc}]*$/u;

/** `HH:MM` on a 24-hour clock; `24:00` ends a window at midnight. */
const clock = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'a time is written HH:MM on a 24-hour clock, for example 06:00');

/** Minutes after midnight of a `HH:MM` time. */
export function minutesOf(time: string): number {
  const [h = '0', m = '0'] = time.split(':');
  return Number(h) * 60 + Number(m);
}

const weekday = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().slice(0, 3).toLowerCase() : value),
  z.enum(WEEKDAYS, { error: () => 'a day is mon, tue, wed, thu, fri, sat or sun' }),
);

const window = z
  .strictObject({
    days: z
      .array(weekday)
      .min(1, 'a window names at least one day')
      .max(7)
      .refine((days) => new Set(days).size === days.length, 'a window names each day once'),
    start: clock,
    end: clock,
    /** Why: for the operator only. Never shown to a recipient or put into a prompt. */
    reason: z.string().max(POLICY_REASON_MAX).regex(SINGLE_LINE, 'a reason is one line').optional(),
  })
  .refine((w) => minutesOf(w.start) < minutesOf(w.end), {
    message: 'a window ends after it starts on the same day; split one that runs past midnight in two',
  });
export type PolicyWindow = z.infer<typeof window>;

const httpsLink = z
  .url({ protocol: /^https$/, error: () => 'a booking link is a full https:// address' })
  .max(500)
  .refine((link) => {
    const url = new URL(link);
    return url.username === '' && url.password === '';
  }, 'a booking link holds no user name or password');

const tier = z.strictObject({
  /** The knowledge-level ids of the install whose verified contacts are in this tier. */
  levels: z
    .array(levelId)
    .max(64)
    .default([])
    .refine((ids) => new Set(ids).size === ids.length, 'a tier names each level once'),
  /** The static booking page this tier may be given (D7). Absent: the next lower tier's page. */
  link: httpsLink.optional(),
  /** Other addresses of the same page (the provider's own address of it): guarded like `link`, never offered. */
  other_links: z.array(httpsLink).max(POLICY_OTHER_LINKS_MAX).default([]),
});
export type PolicyTier = z.infer<typeof tier>;

function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The key a link is compared by: host without `www.`, then the path without trailing slashes, both
 * lower case; the scheme, query and fragment are left out. Also used on links found in outbound text.
 */
export function linkKey(link: string): string | undefined {
  const bare = link.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const cut = bare.search(/[/?#]/);
  const hostPart = (cut === -1 ? bare : bare.slice(0, cut)).toLowerCase().replace(/:\d+$/, '');
  const host = hostPart.replace(/^www\./, '').replace(/\.$/, '');
  if (host === '' || !host.includes('.')) return undefined;
  const rest = cut === -1 ? '' : bare.slice(cut);
  const path = (rest.split(/[?#]/)[0] ?? '').toLowerCase().replace(/\/+$/, '');
  return `${host}${path}`;
}

/** True when the link key `candidate` is the page `key` or a page under it. */
export function keyCovers(key: string, candidate: string): boolean {
  return candidate === key || candidate.startsWith(`${key}/`);
}

export const CalendarPolicySchema = z
  .strictObject({
    /** The format version of the file; 1 is the only one. */
    version: z.literal(1, { error: () => 'version must be 1' }),
    time_zone: z
      .string()
      .min(1)
      .max(80)
      .refine(validTimeZone, 'time_zone must be an IANA time zone, for example America/Chicago'),
    /** Discrete segments are offered in this size (S13.6); never wide ranges. */
    segment_minutes: z
      .number()
      .int()
      .min(15, 'segment_minutes is 15 to 240')
      .max(240, 'segment_minutes is 15 to 240')
      .refine((n) => n % 15 === 0, 'segment_minutes is a multiple of 15')
      .default(SEGMENT_MINUTES_DEFAULT),
    /** Never offered or booked, whoever asks. */
    hard_blocks: z.array(window).max(POLICY_WINDOWS_MAX).default([]),
    /** Offered only after the operator approves that one meeting. */
    approval_only: z.array(window).max(POLICY_WINDOWS_MAX).default([]),
    booking_tiers: z.strictObject({
      outsiders: tier,
      clients: tier.optional(),
      insiders: tier.optional(),
    }),
    /** When ordinary times are offered (S13.6); blocks still apply inside. Default Monday to Friday 09:00-17:00. */
    working_hours: z
      .strictObject({
        days: z
          .array(weekday)
          .min(1)
          .max(7)
          .refine((days) => new Set(days).size === days.length, 'working_hours names each day once'),
        start: clock,
        end: clock,
      })
      .refine((w) => minutesOf(w.start) < minutesOf(w.end), { message: 'working_hours ends after it starts' })
      .default({ days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', end: '17:00' }),
    /**
     * Further calendars of the same account whose busy times count (S13.6, read-only half of D57): ids the
     * calendar adapter knows (Google calendar ids). Never written to; only start and end are read.
     */
    busy_calendars: z.array(z.string().min(1).max(254).regex(SINGLE_LINE)).max(20).default([]),
    /** The other side's waking hours, in their own zone: times outside them are not offered to them. */
    counterparty_hours: z
      .strictObject({ start: clock, end: clock })
      .refine((w) => minutesOf(w.start) < minutesOf(w.end), { message: 'counterparty_hours ends after it starts' })
      .default({ start: '08:00', end: '20:00' }),
    /** The operator's evening, offered as the counterparty's morning when their day does not meet ours. */
    evening_window: z.strictObject({ start: clock, end: clock }).optional(),
    fallbacks: z
      .array(z.enum(POLICY_FALLBACKS, { error: () => 'a fallback is evening_window, async_video or screener_call' }))
      .max(POLICY_FALLBACKS.length)
      .refine((f) => new Set(f).size === f.length, 'fallbacks names each fallback once')
      .default([]),
    /** A screener call is offered no sooner than this many days out. */
    screener_call_min_lead_days: z.number().int().min(0).max(60).default(SCREENER_LEAD_DAYS_DEFAULT),
  })
  .superRefine((policy, ctx) => {
    const tiers = tiersOf(policy);
    const seenLevel = new Map<string, BookingTier>();
    for (const [name, t] of tiers) {
      for (const level of t.levels) {
        const other = seenLevel.get(level);
        if (other !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: ['booking_tiers', name, 'levels'],
            message: `level ${level} is in both ${other} and ${name}; a level belongs to one tier`,
          });
        seenLevel.set(level, name);
      }
    }
    // A link of one tier may not be, or sit under, a link of another: the guard could not tell them apart.
    const links = tiers.flatMap(([name, t]) =>
      [t.link, ...t.other_links].flatMap((link) => {
        const key = link === undefined ? undefined : linkKey(link);
        return key === undefined ? [] : [{ name, key }];
      }),
    );
    for (const a of links)
      for (const b of links)
        if (a.name !== b.name && keyCovers(a.key, b.key))
          ctx.addIssue({
            code: 'custom',
            path: ['booking_tiers', b.name],
            message: `a ${b.name} link is the same page as, or a page under, a ${a.name} link; give each tier its own page`,
          });
    const { evening_window: evening } = policy;
    if (evening !== undefined && minutesOf(evening.start) >= minutesOf(evening.end))
      ctx.addIssue({ code: 'custom', path: ['evening_window'], message: 'evening_window ends after it starts' });
    if (policy.fallbacks.includes('evening_window') && evening === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['evening_window'],
        message: 'the evening_window fallback needs an evening_window: { start, end }',
      });
  });
export type CalendarPolicy = z.infer<typeof CalendarPolicySchema>;

/** The tiers a policy defines, lowest first. */
export function tiersOf(
  policy: Pick<CalendarPolicy, 'booking_tiers'>,
): ReadonlyArray<readonly [BookingTier, PolicyTier]> {
  return BOOKING_TIERS.flatMap((name) => {
    const t = policy.booking_tiers[name];
    return t === undefined ? [] : [[name, t] as const];
  });
}

export type PolicyParseResult = { ok: true; policy: CalendarPolicy } | { ok: false; problems: string[] };

/**
 * Reads a policy from YAML (or JSON) text. Problems name the key and the fix, never echo the
 * operator's values (the file may hold links and reasons that are nobody else's business).
 */
export function parseCalendarPolicy(text: string): PolicyParseResult {
  if (Buffer.byteLength(text, 'utf8') > POLICY_FILE_MAX_BYTES)
    return { ok: false, problems: [`the policy file is larger than ${POLICY_FILE_MAX_BYTES} bytes`] };
  let raw: unknown;
  try {
    raw = parseYaml(text, { maxAliasCount: 0, uniqueKeys: true });
  } catch {
    return { ok: false, problems: ['the policy file is not valid YAML'] };
  }
  const parsed = CalendarPolicySchema.safeParse(raw);
  if (parsed.success) return { ok: true, policy: parsed.data };
  return {
    ok: false,
    problems: parsed.error.issues.map((issue) => {
      const at = issue.path.map(String).join('.');
      return at === '' ? issue.message : `${at}: ${issue.message}`;
    }),
  };
}
