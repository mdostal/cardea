// What the points step (s24-points) puts on the call screen, from the `screen.show` answer and the stream: Cardea's
// quick points with whether the operator hid or pinned each, the agreed and open list, the names and sites heard,
// and the screen's spend in the call. Pure: no React. The words are outside text, only ever shown through
// `UntrustedText`; ids, line numbers, kinds and cents come from the events' data.
import type { StreamEvent } from '../api/events';
import { type ScreenShow, type Untrusted, type UntrustedText, untrustedAt } from '../api/operations';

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
