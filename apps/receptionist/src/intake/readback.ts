// What a setup interview reads back (S16-09): everything the draft holds, line by line, so that a yes covers
// only what was heard. Lines are packed into short spoken pieces with a question after each; a long answer is
// split over pieces and never cut. After a correction only the changed lines are read, then the rest is asked
// about in one go. Built from the checklist by code: the model words none of it.
import { plain } from '../meetings/behaviour/text.js';
import { accept, active, answerAt, answerOf, type Checklist, COMPANY, type Draftee, type Gap } from './checklist.js';
import { ITEMS, type ItemId } from './items.js';
import { lower, spoken, wordsIn, zoneAloud } from './lines.js';

/** The most words, and characters, of one spoken piece. */
export const PIECE_WORDS = 58;
const PIECE_CHARS = 560;
/** A longer line is split. */
const LINE_WORDS = 36;
const LINE_CHARS = 380;
/** A piece that got neither a yes nor a correction this often is left open. */
export const TRIES_MAX = 3;

export interface Line {
  id: string;
  /** `company` or the receptionist it is about: these are read apart. */
  about: string;
  text: string;
  /** What a yes to it settles. */
  gaps: Gap[];
}

const HEARS = {
  outside: ' Callers hear public things only.',
  inside: '',
  both: ' People from outside hear public things only.',
} as const;

const bare = (text: string): string => text.trim().replace(/[.\s]+$/, '');
const sayable = (text: string): string => lower(bare(text));
/** Without the words the line itself starts with: "It never talks about: never say anything about …". */
const NEVER = /^(?:it )?(?:must |should |may )?(?:never|not) (?:(?:say|tell|share|mention|discuss|talk about)\s+)?/i;

/** One line, or several when it is too long to say in one breath. */
function split(line: Line): Line[] {
  const parts: string[][] = [[]];
  for (const word of line.text.split(' ')) {
    const last = parts.at(-1) as string[];
    const long = last.length >= LINE_WORDS || last.join(' ').length + word.length > LINE_CHARS;
    // Rather at a comma than in the middle of a phrase.
    const pause = last.length >= LINE_WORDS / 2 && /[,;.]$/.test(last.at(-1) ?? '');
    if (long || (pause && wordsIn(line.text) > LINE_WORDS)) parts.push([word]);
    else last.push(word);
  }
  return parts.map((words, index) => ({
    ...line,
    id: index === 0 ? line.id : `${line.id}~${index}`,
    text: `${index === 0 ? '' : 'And: '}${words.join(' ')}`,
  }));
}

/** Everything that is read back, in order. Items without an answer have no line. */
export function linesOf(list: Checklist): Line[] {
  const lines: Line[] = [];
  const add = (id: string, about: string, gaps: Gap[], text: string) => lines.push(...split({ id, about, gaps, text }));
  const value = (item: ItemId): string | undefined => {
    const answer = list.company[item];
    return answer === undefined || (answer.state === 'assumed' && ITEMS[item].blank) ? undefined : answer.value;
  };
  const company = (item: ItemId, before: string, after = '') => {
    const held = value(item);
    if (held !== undefined)
      add(
        item,
        COMPANY,
        [{ item, about: COMPANY }],
        `${before} ${sayable(item === 'never_say' ? held.replace(NEVER, '') : held)}.${after}`,
      );
  };
  const name = value('company_name');
  const business = value('business');
  if (name !== undefined) add('company_name', COMPANY, [{ item: 'company_name', about: COMPANY }], `${bare(name)}.`);
  if (business !== undefined) company('business', 'What you do:');
  company('callers', 'Who calls:');
  company('people', 'Your own people:');
  company('may_say', 'It may tell anybody:');
  company('never_say', 'It never talks about:');
  company('hand_over', 'Straight to a person:');
  company('hand_over_to', 'Who takes those:');
  company('booking', 'Appointments:');
  const hours = value('hours');
  if (hours !== undefined) {
    const zone = value('time_zone');
    add(
      'hours',
      COMPANY,
      (['hours', 'time_zone'] as const).map((item) => ({ item, about: COMPANY })),
      `Hours: ${bare(hours)}${zone === undefined ? '' : `, ${bare(zoneAloud(zone))}`}.`,
    );
  }
  company('unknown', "When it doesn't know:");
  company('tone', 'How it sounds:');
  const goesBy = value('name');
  if (goesBy !== undefined) add('name', COMPANY, [{ item: 'name', about: COMPANY }], `Its name: ${bare(goesBy)}.`);
  company('voice', 'Its voice:');
  const other = value('other');
  if (other !== undefined) add('other', COMPANY, [{ item: 'other', about: COMPANY }], `Also: ${bare(other)}.`);
  for (const one of active(list)) {
    const own = (item: 'purpose' | 'call_kinds' | 'levels', before: string, after = '') => {
      const answer = answerOf(list, one, item);
      if (answer === undefined) return;
      add(`${item}@${one.id}`, one.id, [{ item, about: one.id }], `${before} ${sayable(answer.value)}.${after}`);
    };
    const who = spoken(one);
    own('purpose', `${who[0]?.toUpperCase()}${who.slice(1)}. Its job:`);
    own('call_kinds', 'Calls it takes:');
    const choice = answerOf(list, one, 'levels')?.choice;
    own('levels', 'Who it is for:', choice !== undefined && choice in HEARS ? HEARS[choice as keyof typeof HEARS] : '');
  }
  return lines;
}

const isOpen = (list: Checklist, { id, text }: Line): boolean => list.agreed[id] !== text && list.skipped[id] !== text;

/** As many of `lines` as fit in one piece with `around` said before and after them. */
export function pack(lines: readonly Line[], around: string): Line[] {
  const taken: Line[] = [];
  let whole = around;
  for (const line of lines) {
    const next = `${whole} ${line.text}`;
    if (taken.length > 0 && (wordsIn(next) > PIECE_WORDS || next.length > PIECE_CHARS)) break;
    taken.push(line);
    whole = next;
  }
  return taken;
}

export interface Piece {
  ids: string[];
  text: string;
}

const say = (first: string, lines: readonly Line[], question: string): Piece => ({
  ids: lines.map(({ id }) => id),
  text: [first, ...lines.map(({ text }) => text), question].filter(Boolean).join(' '),
});

/** The next piece to read; undefined once everything was agreed to or left open. */
export function nextPiece(list: Checklist): Piece | undefined {
  const open = linesOf(list).filter((line) => isOpen(list, line));
  const about = open[0]?.about;
  if (about === undefined) return undefined;
  const fresh = Object.keys(list.agreed).length === 0 && Object.keys(list.skipped).length === 0;
  const first = fresh ? 'Let me read it back in short pieces.' : '';
  const lines = pack(
    open.filter((line) => line.about === about),
    `${first} Is that right so far?`,
  );
  return say(first, lines, lines.length === open.length ? 'Is that right?' : 'Is that right so far?');
}

/** The waiting piece once more, for somebody who did not catch it. */
export const samePiece = (list: Checklist): Piece => {
  const lines = pack(
    linesOf(list).filter(({ id }) => list.pending.includes(id)),
    'Once more. Is that right?',
  );
  return say('Once more.', lines, 'Is that right?');
};

/** What a correction changed, said first, and then whether what was read with it stands. */
export function correctionPiece(list: Checklist, changed: readonly Line[]): Piece {
  const lines = pack(changed, 'Got it. Does the rest of what I read stand?');
  const ids = new Set(lines.map(({ id }) => id));
  const rest = list.pending.some((id) => !ids.has(id));
  return say('Got it.', lines, rest ? 'Does the rest of what I read stand?' : 'Is that right now?');
}

/** They said yes: the waiting lines are agreed as they were heard, and a suggestion among them is now theirs. */
export function agree(list: Checklist, quote: string): void {
  const lines = linesOf(list);
  for (const { id, text } of lines) if (list.pending.includes(id)) list.agreed[id] = text;
  const settled = (gap: Gap): boolean =>
    lines
      .filter(({ gaps }) => gaps.some(({ item, about }) => item === gap.item && about === gap.about))
      .every(({ id, text }) => list.agreed[id] === text);
  for (const line of lines) {
    if (!list.pending.includes(line.id)) continue;
    for (const gap of line.gaps) if (answerAt(list, gap) !== undefined && settled(gap)) accept(list, gap, quote);
  }
  list.pending = [];
  list.tries = {};
}

/** Leaves the waiting lines open for the operator. */
export function skip(list: Checklist): void {
  for (const { id, text } of linesOf(list)) if (list.pending.includes(id)) list.skipped[id] = text;
  list.pending = [];
  list.tries = {};
}

/** Whether everything about a receptionist, and about the company, was heard and agreed to. */
export function confirmed(list: Checklist, one: Draftee): boolean {
  const lines = linesOf(list).filter(({ about }) => about === COMPANY || about === one.id);
  return (
    lines.some(({ about }) => about === one.id) &&
    lines.every(({ id, text }) => list.agreed[id] !== undefined && plain(list.agreed[id]) === plain(text))
  );
}
