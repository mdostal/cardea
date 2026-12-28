// What the points step (s24-points) puts on the call screen, from the `screen.show` answer and the stream: Cardea's
// quick points with whether the operator hid or pinned each, the agreed and open list, the names and sites heard,
// and the screen's spend in the call. Pure: no React. The words are outside text, only ever shown through
// `UntrustedText`; ids, line numbers, kinds and cents come from the events' data.
import type { StreamEvent } from '../api/events';
import {
  type ScreenLookupRow,
  type ScreenShow,
  type Untrusted,
  type UntrustedText,
  untrustedAt,
} from '../api/operations';

type Shown = { data: ScreenShow; untrusted: Untrusted } | null;

export interface ScreenPoint {
  id: string;
  text: UntrustedText | undefined;
  lines: number[];
  hidden: boolean;
  pinned: boolean;
}

export interface ScreenItem {
  id: string;
  kind: 'agreed' | 'open';
  text: UntrustedText | undefined;
  lines: number[];
}

export interface ScreenCandidate {
  id: string;
  text: UntrustedText | undefined;
  lines: number[];
}

export interface ScreenLookupShown {
  id: string;
  state: ScreenLookupRow['state'];
  reason: string | null;
  candidateId: string | null;
  host: UntrustedText | undefined;
  description: UntrustedText | undefined;
  at: string;
}

export interface ScreenClaim {
  claim: UntrustedText | undefined;
  source: UntrustedText | undefined;
}

export interface ScreenSpendShown {
  spentCents: number;
  limitCents: number;
  stopped: boolean;
}

const id = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[pic][1-9][0-9]{0,3}$/.test(value) ? value : undefined;
const lines = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((n): n is number => Number.isSafeInteger(n) && n > 0) : [];
const cents = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const mine = (events: readonly StreamEvent[], meetingId: string, type: string) =>
  events.filter((event) => event.type === type && event.meetingId === meetingId);

/** Cardea's points, oldest first; a later event of the same point changes only its flags, never its text. */
export function pointsOf(events: readonly StreamEvent[], meetingId: string, shown: Shown): ScreenPoint[] {
  const points = new Map<string, ScreenPoint>();
  (shown?.data.points ?? []).forEach((point, index) => {
    points.set(point.id, {
      id: point.id,
      text: shown ? untrustedAt(shown.untrusted, `points[${index}].text`) : undefined,
      lines: point.lines,
      hidden: point.hidden,
      pinned: point.pinned,
    });
  });
  for (const event of mine(events, meetingId, 'screen.point')) {
    const pointId = id(event.data.pointId);
    if (pointId === undefined) continue;
    const was = points.get(pointId);
    points.set(pointId, {
      id: pointId,
      text: was?.text ?? untrustedAt(event.untrusted, 'text'),
      lines: was?.lines ?? lines(event.data.lines),
      hidden: typeof event.data.hidden === 'boolean' ? event.data.hidden : (was?.hidden ?? false),
      pinned: typeof event.data.pinned === 'boolean' ? event.data.pinned : (was?.pinned ?? false),
    });
  }
  // Pinned points first, each group in the order they came.
  const all = [...points.values()];
  return [...all.filter((point) => point.pinned), ...all.filter((point) => !point.pinned)];
}

/** The agreed and open list: one item per id, of its latest kind; a dropped item leaves it. */
export function itemsOf(events: readonly StreamEvent[], meetingId: string, shown: Shown): ScreenItem[] {
  const items = new Map<string, ScreenItem>();
  (shown?.data.agenda ?? []).forEach((item, index) => {
    items.set(item.id, {
      id: item.id,
      kind: item.kind,
      text: shown ? untrustedAt(shown.untrusted, `agenda[${index}].text`) : undefined,
      lines: item.lines,
    });
  });
  for (const event of mine(events, meetingId, 'screen.agenda')) {
    const itemId = id(event.data.itemId);
    if (itemId === undefined) continue;
    if (event.data.change === 'dropped') {
      items.delete(itemId);
      continue;
    }
    const kind = event.data.kind === 'agreed' || event.data.kind === 'open' ? event.data.kind : undefined;
    if (kind === undefined) continue;
    items.set(itemId, {
      id: itemId,
      kind,
      text: untrustedAt(event.untrusted, 'text') ?? items.get(itemId)?.text,
      lines: lines(event.data.lines),
    });
  }
  return [...items.values()];
}

/** The names and sites somebody said, which a lookup may take. */
export function candidatesOf(events: readonly StreamEvent[], meetingId: string, shown: Shown): ScreenCandidate[] {
  const candidates = new Map<string, ScreenCandidate>();
  (shown?.data.candidates ?? []).forEach((candidate, index) => {
    candidates.set(candidate.id, {
      id: candidate.id,
      text: shown ? untrustedAt(shown.untrusted, `candidates[${index}].text`) : undefined,
      lines: candidate.lines,
    });
  });
  for (const event of mine(events, meetingId, 'screen.candidate')) {
    const candidateId = id(event.data.candidateId);
    if (candidateId === undefined || candidates.has(candidateId)) continue;
    candidates.set(candidateId, {
      id: candidateId,
      text: untrustedAt(event.untrusted, 'text'),
      lines: lines(event.data.lines),
    });
  }
  return [...candidates.values()];
}

const LOOKUP_STATES: readonly ScreenLookupRow['state'][] = ['pending', 'found', 'nothing', 'refused', 'failed'];
const lookupId = (value: unknown): string | undefined =>
  typeof value === 'string' && /^l[0-9a-z]{1,16}-[1-9][0-9]{0,6}$/.test(value) ? value : undefined;
const word = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-z_]{1,32}$/.test(value) ? value : null;

/**
 * The lookups of the call (s24-research), oldest first, each at its latest state: what `screen.show` saw, then the
 * stream's `screen.lookup` events, and `answered`, what this screen's own presses were answered, until the stream
 * brings them. The host and the description are the page's own words, never instructions.
 */
export function lookupsOf(
  events: readonly StreamEvent[],
  meetingId: string,
  shown: Shown,
  answered: readonly ScreenLookupShown[] = [],
): ScreenLookupShown[] {
  const lookups = new Map<string, ScreenLookupShown>();
  (shown?.data.lookups ?? []).forEach((lookup, index) => {
    lookups.set(lookup.id, {
      id: lookup.id,
      state: lookup.state,
      reason: lookup.reason,
      candidateId: lookup.candidate,
      host: shown ? untrustedAt(shown.untrusted, `lookups[${index}].host`) : undefined,
      description: shown ? untrustedAt(shown.untrusted, `lookups[${index}].description`) : undefined,
      at: lookup.at,
    });
  });
  for (const lookup of answered) if (!lookups.has(lookup.id)) lookups.set(lookup.id, lookup);
  for (const event of mine(events, meetingId, 'screen.lookup')) {
    const id = lookupId(event.data.lookupId);
    const state = LOOKUP_STATES.find((s) => s === event.data.state);
    if (id === undefined || state === undefined) continue;
    const was = lookups.get(id);
    lookups.set(id, {
      id,
      state,
      reason: word(event.data.reason),
      candidateId: typeof event.data.candidateId === 'string' ? event.data.candidateId : (was?.candidateId ?? null),
      host: untrustedAt(event.untrusted, 'host') ?? was?.host,
      description: untrustedAt(event.untrusted, 'description'),
      at: event.at,
    });
  }
  return [...lookups.values()];
}

/**
 * The site a lookup read, `https:` only, to open in a new tab: none for a refused lookup, whose host was never a
 * company website, or for a host that is not a plain lower-case host name.
 */
export function siteOf(lookup: ScreenLookupShown): string | undefined {
  const host = lookup.host?.text;
  if (lookup.state === 'refused' || host === undefined || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return undefined;
  const url = new URL(`https://${host}/`);
  return url.protocol === 'https:' && url.hostname === host ? url.href : undefined;
}

/** The booking's research brief: its claims, each with its source; null when the meeting has none. */
export function briefOf(shown: Shown): ScreenClaim[] | null {
  const brief = shown?.data.brief;
  if (!shown || brief === undefined || brief === null || brief.claims.length === 0) return null;
  return brief.claims.map((_claim, index) => ({
    claim: untrustedAt(shown.untrusted, `brief.claims[${index}].claim`),
    source: untrustedAt(shown.untrusted, `brief.claims[${index}].source`),
  }));
}

/** What one lookup says, in words: "Looking up", "Nothing found on its homepage", or why it was refused. */
export function lookupText(lookup: ScreenLookupShown): string {
  if (lookup.state === 'pending') return 'Looking up…';
  if (lookup.state === 'found') return `Read from its homepage at ${lookup.at.slice(11, 16)} UTC`;
  if (lookup.state === 'nothing') return 'Nothing found on its homepage';
  if (lookup.state === 'failed') return 'The homepage did not answer';
  return LOOKUP_REFUSED[lookup.reason ?? ''] ?? 'Not looked up';
}

const LOOKUP_REFUSED: Record<string, string> = {
  not_a_company: 'Not looked up: not a company website',
  switched_off: 'Not looked up: lookups are switched off',
  limit: 'Not looked up: this call reached its 10 lookups',
  not_in_call: 'Not looked up: Cardea is not in this call',
  listening_stopped: 'Not looked up: listening was stopped',
  ended: 'Not looked up: the call ended',
};

/**
 * The screen's spend: the figure of the latest `screen.state` that carries one, else what `screen.show` saw. Once
 * a step stopped at the limit the spend stays stopped for the call.
 */
export function spendOf(events: readonly StreamEvent[], meetingId: string, shown: Shown): ScreenSpendShown | null {
  const states = mine(events, meetingId, 'screen.state');
  const latest = states.findLast(
    (event) => cents(event.data.spentCents) !== undefined && cents(event.data.limitCents) !== undefined,
  );
  const stopped =
    shown?.data.spend?.stopped === true ||
    states.some((event) => event.data.state === 'stopped' && event.data.reason === 'spend_limit');
  if (latest !== undefined) {
    return {
      spentCents: cents(latest.data.spentCents) ?? 0,
      limitCents: cents(latest.data.limitCents) ?? 0,
      stopped,
    };
  }
  const spend = shown?.data.spend;
  return spend ? { spentCents: spend.spent_cents, limitCents: spend.limit_cents, stopped } : null;
}

/** The band's line: "Notes and answers: 12¢ of 40¢ so far". */
export function spendText(spend: ScreenSpendShown | null): string {
  if (spend === null) return 'Notes and answers: nothing spent yet';
  const line = `Notes and answers: ${spend.spentCents}¢ of ${spend.limitCents}¢ so far`;
  return spend.stopped ? `${line}, limit reached` : line;
}

/** The line a step stopped at the spend limit shows. */
export const SPEND_STOPPED =
  "Cardea's notes and answers stopped: this call reached its spend limit. Your own notes still work.";

/** "line 3", "lines 2 and 6": where an item or point came from in the call. */
export function linesText(numbers: readonly number[]): string {
  if (numbers.length === 0) return '';
  if (numbers.length === 1) return `line ${numbers[0]}`;
  return `lines ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
}
