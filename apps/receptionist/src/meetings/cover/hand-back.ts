// Cover for me, handing back (s19-hand-back): what is fixed in code once the operator arrives while it hosts.
//
// - the reply it is saying plays out; no new turn starts (behaviour.ts). Then one status line:
//   "Sam is here. We have talked about the timeline and the budget; next on the agenda is staffing.";
// - that line is built from two things only: the meeting's agenda items and what was said in the room while it
//   covered. A topic is an agenda item somebody in the room spoke about. Nothing else reaches it: not the research
//   brief, not a note for the operator, not anything the model said (G10). It is plain words of the assistant's;
// - on Meet's captions the operator's first words come 4 to 5 seconds late: the line waits for 1.5 seconds of
//   quiet, at most 5 seconds, and is dropped otherwise, so it never talks over the operator;
// - the fuller catch-up (what was discussed, open questions, what waits for the operator) goes to the live view
//   only, as untrusted text; a notice channel gets "catch-up ready" and a link (decision 6 (a)).
//
// Room text is data here: it is matched and quoted back to the operator, never followed (D38, D42).
import { READ_MAX_CHARS } from '../behaviour/text.js';

/** Who handed back: the operator was seen in the room, or pressed "I am here" or "hand back". */
export const HAND_BACK_BY = ['seen', 'button'] as const;
export type HandBackBy = (typeof HAND_BACK_BY)[number];

/** The quiet the status line waits for, and the longest it waits before it drops the line. */
export const HAND_BACK_PAUSE_MS = 1_500;
export const HAND_BACK_WAIT_MS = 5_000;

/** How much of the room it keeps while it covers, for the status line and the catch-up. */
export const COVER_HEARD_MAX = 200;
/** The catch-up's own cap, under the live view's untrusted text cap. */
export const CATCH_UP_MAX_CHARS = 1_800;
/** Agenda items it reads; an agenda item longer than this is cut, never said whole. */
const AGENDA_MAX = 20;
const ITEM_MAX_CHARS = 60;

/** The notice on a notice channel: never the catch-up itself, which is what guests said (decision 6 (a)). */
export const CATCH_UP_READY = 'Catch-up ready.';
export function catchUpNotice(link: string | undefined): string {
  return link === undefined ? CATCH_UP_READY : `${CATCH_UP_READY} ${link}`;
}

/** What the room said while it covered: the room's lines, and the ones it said wait for the operator. */
export interface CoverHeard {
  /** Lines said in the room, in order, as heard. */
  room: readonly string[];
  /** Room lines that asked for what only the operator decides (a price, a contract, a promise). */
  waits: readonly string[];
}

const words = (text: string): string[] =>
  text
    .slice(0, READ_MAX_CHARS)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((word) => word.length > 0);

const SMALL = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'for',
  'to',
  'in',
  'on',
  'with',
  'our',
  'your',
  'review',
  'next',
]);

/** An agenda item, as it may be said: one line, no more than 60 characters. */
function itemText(item: string): string {
  const one = item
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(one).slice(0, ITEM_MAX_CHARS).join('').trim();
}

/** The agenda items, cleaned, at most 20, no empties and no repeats. */
function itemsOf(agenda: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of agenda.slice(0, AGENDA_MAX)) {
    const item = itemText(raw);
    const key = item.toLowerCase();
    if (item === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** True when somebody in the room spoke about `item`: every one of its own words was said in one line. */
function talkedAbout(item: string, room: readonly string[]): boolean {
  const own = words(item).filter((word) => !SMALL.has(word));
  const wanted = own.length > 0 ? own : words(item);
  if (wanted.length === 0) return false;
  return room.some((line) => {
    const said = new Set(words(line));
    return wanted.every(
      (word) => said.has(word) || said.has(`${word}s`) || (word.endsWith('s') && said.has(word.slice(0, -1))),
    );
  });
}

/** Which agenda items the room spoke about, and the first it has not spoken about yet. */
export function agendaState(
  agenda: readonly string[],
  room: readonly string[],
): { talked: string[]; next: string | undefined } {
  const items = itemsOf(agenda);
  const talked = items.filter((item) => talkedAbout(item, room));
  const next = items.find((item) => !talked.includes(item));
  return { talked, next };
}

const list = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] as string}`;

/**
 * The one line it says when it hands back. Only the operator's spoken name, the agenda items the room spoke
 * about, and the next agenda item: never a brief fact, a private note or a word of the model's (G10, S19.41).
 */
export function handBackLine(spoken: string, agenda: readonly string[], room: readonly string[]): string {
  const { talked, next } = agendaState(agenda, room);
  const here = `${spoken} is here.`;
  const shown = talked.slice(0, 3);
  if (shown.length > 0 && next !== undefined)
    return `${here} We have talked about ${list(shown)}; next on the agenda is ${next}.`;
  if (shown.length > 0) return `${here} We have talked about ${list(shown)}.`;
  if (next !== undefined) return `${here} Next on the agenda is ${next}.`;
  return here;
}

/** A room line as the catch-up quotes it: one line, capped. */
const quoted = (line: string): string => Array.from(line.replace(/\s+/g, ' ').trim()).slice(0, 200).join('');

const QUESTION = /\?\s*$|^(?:who|what|when|where|why|how|which|can|could|should|would|will|do|does|did|is|are)\b/i;

/**
 * The fuller catch-up for the operator, in the live view only: what was discussed (the agenda items the room spoke
 * about, and how much was said), the questions the room asked, and what waits for the operator. It quotes guests,
 * so it is untrusted text to every client and never leaves the machine on a notice channel (decision 6 (a)).
 */
export function catchUp(spoken: string, agenda: readonly string[], heard: CoverHeard): string {
  const { talked, next } = agendaState(agenda, heard.room);
  const parts: string[] = [];
  const lines = heard.room.length;
  parts.push(
    talked.length > 0
      ? `Discussed: ${list(talked)} (${lines} line${lines === 1 ? '' : 's'} in the room).`
      : `Discussed: ${lines} line${lines === 1 ? '' : 's'} in the room, no agenda item yet.`,
  );
  if (next !== undefined) parts.push(`Next on the agenda: ${next}.`);
  const waits = new Set(heard.waits.map(quoted));
  const open = heard.room
    .map(quoted)
    .filter((line) => line !== '' && QUESTION.test(line) && !waits.has(line))
    .slice(-5);
  if (open.length > 0) parts.push(`Open questions: ${open.map((line) => `"${line}"`).join('; ')}`);
  if (waits.size > 0)
    parts.push(
      `Waits for ${spoken}: ${[...waits]
        .slice(-5)
        .map((line) => `"${line}"`)
        .join('; ')}`,
    );
  else parts.push(`Waits for ${spoken}: nothing.`);
  const whole = parts.join('\n');
  return Array.from(whole).slice(0, CATCH_UP_MAX_CHARS).join('');
}

export interface PauseClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * Waits for a pause in the room: true once nobody was heard for 1.5 seconds since it began to wait, false when
 * 5 seconds pass first. `lastHeardAt` is when anybody was last heard; on Meet captions the operator's first words
 * arrive 4-5 seconds late, so it always waits the full pause, even after a quiet room.
 */
export function waitForPause(clock: PauseClock, lastHeardAt: () => number): Promise<boolean> {
  const started = clock.now();
  return new Promise((resolve) => {
    const check = (): void => {
      const now = clock.now();
      const quietFor = now - Math.max(lastHeardAt(), started);
      if (quietFor >= HAND_BACK_PAUSE_MS) {
        resolve(true);
        return;
      }
      const left = started + HAND_BACK_WAIT_MS - now;
      if (left <= 0) {
        resolve(false);
        return;
      }
      clock.setTimeout(check, Math.min(HAND_BACK_PAUSE_MS - quietFor, left));
    };
    check();
  });
}

/** What a hand-back needs of the meeting (s19-hand-back). */
export interface HandBackMeeting {
  behaviour: {
    handBack(): { done: Promise<void>; heard: CoverHeard } | undefined;
    handedBackSaid(): void;
    lastHeardAt(): number;
  };
  clock: PauseClock;
  /** The operator's name as it says it in the room. */
  spokenName: string;
  /** The meeting's agenda items: operator text, never read from the room. */
  agenda: readonly string[];
  /** Says one line in the room, as its own line (never through the model). */
  speak(line: string): Promise<void>;
}

/**
 * Hands back in a running meeting: the turn being answered is the last, and plays out; then, after a pause in the
 * room, the one status line; with no pause in 5 seconds the line is dropped. Turns are heard again (addressed only)
 * once the line was said or dropped. The catch-up for the live view comes back at once, and `said` settles with the
 * line once it was said (undefined when it was dropped). Undefined where it was not hosting.
 */
export function handBackMeeting(
  meeting: HandBackMeeting,
): { catchUp: string; said: Promise<string | undefined> } | undefined {
  const handed = meeting.behaviour.handBack();
  if (handed === undefined) return undefined;
  const said = (async (): Promise<string | undefined> => {
    try {
      await handed.done;
      if (!(await waitForPause(meeting.clock, () => meeting.behaviour.lastHeardAt()))) return undefined;
      const line = handBackLine(meeting.spokenName, meeting.agenda, handed.heard.room);
      await meeting.speak(line);
      return line;
    } finally {
      meeting.behaviour.handedBackSaid();
    }
  })();
  return { catchUp: catchUp(meeting.spokenName, meeting.agenda, handed.heard), said };
}
