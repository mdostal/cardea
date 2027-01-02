// "Robin, be quiet for the rest of the call": which command was said in the room, decided by code and
// not by the model; who may give it is commands.ts. It counts with the assistant's name in it, or right after its own
// words when nobody else's name is in it. A command is a part of what was said that asks for it and nothing else, so a
// story about being quiet is not one. English, like the other fixed phrases. Text from outside: it is only compared.
import { ownNames } from './addressed.js';
import { type MeetingCommand, QUIET_NOW_MS } from './commands.js';
import { nearlyNamed } from './not-mine.js';
import { holds, plain, READ_MAX_CHARS } from './text.js';

/** How long after its own words a request without a name is taken as meant for it. */
export const QUIET_AFTER_MS = 10_000;

const FILLER =
  '(?:please|now|ok|okay|and|so|well|then|just|hey|hi|hello|no|yes|yeah|sorry|right|alright|all right|oh|um|uh|shh|stop|enough|thats enough|thank you|thanks|but|actually|seriously|wait|hold on|excuse me|listen|look|great|good|fine|perfect|got it|come on|you|im sorry)';
const BEFORE = `(?:${FILLER} )*`;
const TOLD =
  '(?:(?:(?:i|we) (?:really )?(?:want|need|would like|would prefer|have to ask|must ask|am asking|are asking|ask) you to|(?:id|wed) (?:like|prefer) you to|you (?:must|should|need to|have to|had better|can)|(?:can|could|would|will) you) )?';
const SOFT = '(?:(?:please|just|now|only|also|maybe) )*';
/** Asks for quiet whatever is said after it: "be quiet, we need to talk". */
const HUSH =
  '(?:(?:be|stay|keep|remain|go) (?:(?:completely|totally|a bit|very|more|really) )?(?:quiet|silent)|shut up|hush|shush|pipe down|mute yourself|(?:be|stay|go) on mute|go mute)';
/** "Be quite" is a common recognizer mishearing of "be quiet", only at the end of a request (never "be quite honest"). */
const QUITE = '(?:be|stay|keep) (?:(?:completely|totally|a bit|very|more|really) )?quite';
/** Asks for it only when nothing else follows: "stop talking", not "stop talking to the painter". */
const STILL =
  '(?:quiet|silence|stop (?:talking|speaking|interrupting(?: us| me| people)?|chiming in|butting in|commenting|responding|answering)|no more talking|(?:dont|do not) (?:talk|speak|interrupt(?: us| me)?|say (?:anything|another word|a word|more)|chime in)(?: else)?|say nothing(?: else)?|not another word)';
/** Quiet for now, and only with its name: "Robin, stop", "Robin, not now", "Robin, let me finish", "Robin, mute". */
const COUNT = '(?:a|an|one|two|three|five|ten|fifteen|twenty|thirty|a few|a couple of|\\d+)';
const CALLED = `(?:stop|stop it|not now|mute|let (?:me|us|him|her|them) (?:finish|talk|speak)|enough|(?:thats|that is|that will be) enough|thatll do|that will do|(?:(?:give|allow) (?:us|me) (?:just )?${COUNT} (?:more )?(?:moment|minute|second|sec|bit)s?(?: alone| to talk| of quiet)?))`;
/** "Just take notes": it changes how the assistant is in the meeting, not only whether it is quiet. */
const NOTES = '(?:(?:just|only) (?:listen|take notes)(?: and (?:listen|take notes))?|listen only|take notes only)';
const MEETING = '(?:the|this|our) (?:meeting|call|conversation|session)';
const TIME = `for (?:just )?(?:${COUNT}|the next(?: \\w+)?|half an) (?:more )?(?:moment|minute|second|sec|bit|while|hour)s?`;
const DURATION = `(?:for now|${TIME}|for (?:the )?(?:rest|remainder) of (?:${MEETING}|the day|the time|it)|(?:for|during|in) ${MEETING}|from (?:now|here) on|any ?more|any longer|at all|today)`;
const TAIL_COMMON = `please|right now|now|${DURATION}|will you|would you|thanks|thank you|for (?:us|me)|and (?:just |only )?(?:listen|take notes|keep taking notes)|(?:until|till|while|unless|because) .+`;
const TAIL = `(?:(?:${TAIL_COMMON}|ok|okay)(?: |$))*`;
/** "Be quite okay" is an adjective phrase, not "be quiet, okay". */
const QUITE_TAIL = `(?:(?:${TAIL_COMMON})(?: |$))*`;
const LOOSE = new RegExp(
  `^${BEFORE}${TOLD}${SOFT}${HUSH}(?! (?:about|on that|as|when|if|in a |in meetings|during a |too\\b))(?: .*)?$`,
);
const STRICT = new RegExp(`^${BEFORE}${TOLD}${SOFT}(?:(?:${HUSH}|${STILL})(?: ${TAIL})?|${QUITE}(?: ${QUITE_TAIL})?)$`);
const WITH_NAME = new RegExp(`^${BEFORE}${TOLD}${SOFT}${CALLED}(?: ${TAIL})?$`);
const ONLY_NOTES = new RegExp(`^${BEFORE}${TOLD}${NOTES}(?: ${TAIL})?$`);
/** "Be quiet" and "shut up" ask for the rest of the meeting; "stop talking" for now, unless more is said. */
const LASTS = new RegExp(`${HUSH}|${QUITE}|\\bwould you mind (?:being|staying|keeping)`);
const FOR_THE_REST = new RegExp(
  `\\b(?:for (?:the )?(?:rest|remainder)|from (?:now|here) on|(?:for|during|in) ${MEETING}|any ?more|any longer|at all|today)\\b`,
);
const FOR_NOW = new RegExp(`\\b(?:for now|${TIME})\\b`);
const ONLY_DURATION = new RegExp(`^${BEFORE}${DURATION}(?: ${FILLER})*$`);
/** Declarative capability check with a trailing tag question: "Marlow, you can go mute, right?". */
const DECLARATIVE_MODAL = new RegExp(`^${BEFORE}you (?:can|should) `);
const TAG_QUESTION = /^(?:right|no|isnt it|is that (?:right|true|how it works)|correct|yeah)$/;
const SOFT_WORD = '(?:please|just|now|only|also|maybe)';
const LEAD_MODAL =
  '(?:(?:i|we) (?:really )?(?:want|need|would like|would prefer|have to ask|must ask|am asking|are asking|ask) you(?: to)?|(?:id|wed) (?:like|prefer) you(?: to)?|you (?:must|should|need(?: to)?|have(?: to)?|had better|can)|(?:can|could|would|will) you|would you mind)';
const LEAD_VERB = '(?:be|stay|keep|remain|go|dont|do not|just|only)';
const LEAD_PART = new RegExp(
  `^${BEFORE}(?:${LEAD_MODAL}(?: ${SOFT_WORD})*(?: ${LEAD_VERB})?|(?:${SOFT_WORD} )*${LEAD_VERB})$`,
);
const MINUTES: Readonly<Record<string, number>> = {
  five: 5,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  'half an': 30,
};
const HOW_LONG =
  /\bfor (?:just )?(?:the next )?(half an|an|one|two|three|five|ten|fifteen|twenty|thirty|\d+) (?:more )?(minute|hour)s?\b/;
const SPEAK =
  '(?:(?:start |begin )?(?:talk|speak|answer|join in|chime in|talking|speaking|answering)(?: (?:to us|with us))?)';
const MAY = '(?:you (?:can|may|are allowed to)|(?:its|it is) (?:ok|okay|fine) to|feel free to)';
const AGAIN = new RegExp(
  `^${BEFORE}(?:${MAY} (?:now )?${SPEAK}(?: again| now| freely)*|(?:please )?${SPEAK}(?: again| now)+|unmute(?: yourself)?|come back in)(?: (?:please|now|again|if you like|if you want))*$`,
);
const MIND = new RegExp(
  `^${BEFORE}would you mind (?:please )?(?:(?:being|staying|keeping) (?:quiet|silent)|not (?:talking|speaking|interrupting|answering))(?: ${TAIL})?$`,
);
/** The words before are somebody else's: "He told her: be quiet!" What the speaker said themselves is an order. */
const REPORTS =
  /\b(?:says?|said|tells?|told|asks?|asked|shouts?|shouted|yelled|whispered|replied|answered|was like)(?: (?:to )?(?:me|us|him|her|them|it|everybody|everyone|\w+))?$/;
const OWN_WORDS = /\b(?:i|we)(?: just| already)? (?:say|said|tell|told|ask|asked)(?: \w+)?$/;
const ONLY_FILLER = new RegExp(`^${FILLER}(?: ${FILLER})*$`);
/** Starts of a duration or continuation clause that may still be unfinished in a live caption ("for two", "for the"). */
const DURATION_START =
  /^(?:for|until|till|while|through|during|unless|because|from (?:now|here)|any ?more|any longer|at all|today|in (?:the|this|our)|the (?:rest|remainder)|and (?:just|only|listen|take))\b/;
/** Words that continue a quieting phrase without punctuation ("stop" + "talking", "be quiet" + "now"). */
const PHRASE_CONT =
  /^(?:talking|speaking|interrupting|chiming|butting|commenting|responding|answering|it|quiet|silent|quite|up|down|yourself|on|mute|now|right|please|only|notes|listen|taking|alone|more|else|again)\b/;

export interface QuietContext {
  receptionistName: string;
  /** It speaks, or stopped speaking less than `QUIET_AFTER_MS` ago. */
  justSpoke: boolean;
  /** Who is there, by the names the meeting shows. */
  people?: readonly string[];
}

export interface SaidCommand {
  command: Extract<MeetingCommand, 'quiet_rest' | 'quiet_now' | 'only_notes' | 'speak_again'>;
  /** How long it is to be quiet, where they said a time longer than "for now" is. */
  forMs?: number;
  /** The assistant's name was in it. */
  named: boolean;
}

/** The command somebody gave the assistant with these words; undefined when they are no command. */
export function commandIn(
  text: string,
  { receptionistName, justSpoke, people = [] }: QuietContext,
): SaidCommand | undefined {
  const own = ownNames(receptionistName);
  const others = people.map(plain).filter((name) => name !== '' && !own.includes(name));
  const theirs = new Set(others.flatMap((name) => [name, name.split(' ')[0] ?? '']));
  const whole = plain(receptionistName);
  /** Its name as it was misheard, where it is called: enough to be quiet, never to speak again. */
  const misheard = (part: string): string | undefined => {
    const words = part.split(' ');
    const word = words.find((_, at) => !ONLY_FILLER.test(words.slice(0, at + 1).join(' ')));
    return word !== undefined &&
      !theirs.has(word) &&
      [whole, whole.split(' ')[0] ?? ''].some((name) => nearlyNamed(word, name))
      ? word
      : undefined;
  };
  /** The part without the receptionist's name; `named` when the name was in it. */
  const parts = partsOf(text).map(({ part, goesOn, question }) => {
    const name = own.find((one) => holds(part, one));
    const near = name ?? misheard(part);
    const words = near === undefined ? part : ` ${part} `.replace(` ${near} `, ' ').trim();
    return { words, named: near !== undefined, near: name === undefined && near !== undefined, goesOn, question };
  });
  /** What stands right before it says that somebody else said it. */
  const reported = (at: number): boolean => {
    const before = parts[at - 1];
    return before?.goesOn === true && REPORTS.test(before.words) && !OWN_WORDS.test(before.words);
  };
  /** "Marlow, you can go mute, right?" / "You can go mute, Marlow, right?": a question about capability, not an order. */
  const tagQuestion = (at: number): boolean => {
    const part = parts[at];
    if (part === undefined || !part.goesOn || !DECLARATIVE_MODAL.test(part.words)) return false;
    let hasTag = false;
    for (let j = at + 1; j < parts.length; j += 1) {
      const next = parts[j];
      if (next === undefined) break;
      if (TAG_QUESTION.test(next.words)) hasTag = true;
      else if (!calls(j) && !ONLY_FILLER.test(next.words)) return false;
      if (!next.goesOn) return hasTag && next.question;
    }
    return false;
  };
  /** Nothing but its name, with or without a greeting: it is called. */
  const calls = (at: number): boolean => {
    const part = parts[at];
    return part?.named === true && (part.words === '' || ONLY_FILLER.test(part.words));
  };
  /** One or two words beside the request that are no filler: somebody else is called. */
  const callsAnother = (at: number): boolean => {
    const part = parts[at];
    if (part === undefined || part.named || part.words.split(' ').length > 2) return false;
    return !ONLY_FILLER.test(part.words) && !OWN_WORDS.test(part.words);
  };
  /** It is called before this part, with at most "thank you" or the like between them. */
  const calledBefore = (at: number): boolean => {
    let before = at - 1;
    while (parts[before]?.named === false && ONLY_FILLER.test(parts[before]?.words ?? '')) before -= 1;
    return calls(before);
  };
  const said = plain(text);
  const namesAnother = others.some((name) => holds(said, name) || holds(said, name.split(' ')[0] ?? ''));
  const named = parts.some((part) => part.named);
  /** `loose`: a part the name is said with may go on with anything: "be quiet, we need to talk". */
  const asked = (
    strict: (words: string) => boolean,
    loose: (words: string) => boolean = strict,
  ): number | undefined => {
    const index = parts.findIndex(({ words, named: here }, at) => {
      if (reported(at) || tagQuestion(at)) return false;
      const matches = strict(words) || loose(words);
      if (here && words !== '') return matches;
      // "Sam, be quiet! Robin, go on with the list.": the name after it begins something else, said to somebody else.
      const nextIsNew = callsAnother(at - 1) && parts[at + 2] !== undefined;
      if (calledBefore(at) || (calls(at + 1) && !nextIsNew)) return matches;
      if (!strict(words) || callsAnother(at - 1) || callsAnother(at + 1)) return false;
      // Called somewhere else in the same breath: "Thank you, Robin. That will do. Be quiet now."
      return parts.some((_, other) => calls(other)) || (justSpoke && !namesAnother);
    });
    return index < 0 ? undefined : index;
  };

  /** One of the parts with its name in it, or right beside its name. */
  const called = (match: RegExp): number | undefined => {
    const index = parts.findIndex(
      ({ words, named: here }, at) =>
        words !== '' &&
        !reported(at) &&
        !tagQuestion(at) &&
        match.test(words) &&
        (here || calledBefore(at) || (calls(at + 1) && !callsAnother(at - 1))),
    );
    return index < 0 ? undefined : index;
  };
  /** Only the part that holds the order, plus any comma-separated pure duration right after it. */
  const scopeOf = (at: number): string => {
    const picked = [parts[at]?.words ?? ''];
    let next = at;
    while (parts[next]?.goesOn === true && parts[next + 1] !== undefined) {
      next += 1;
      const words = parts[next]?.words ?? '';
      if (ONLY_FILLER.test(words)) continue;
      if (ONLY_DURATION.test(words)) {
        picked.push(words);
        continue;
      }
      break;
    }
    return picked.join(' ');
  };
  /** How long: as they said in that clause, otherwise as such words are meant. */
  const quiet = (lasts: boolean, scope: string): SaidCommand => {
    if (FOR_THE_REST.test(scope) || (lasts && !FOR_NOW.test(scope))) return { command: 'quiet_rest', named };
    const [, count = '', unit] = HOW_LONG.exec(scope) ?? [];
    const minutes = (MINUTES[count] ?? (Number(count) || 1)) * (unit === 'hour' && count !== 'half an' ? 60 : 1);
    return { command: 'quiet_now', named, ...(minutes * 60_000 > QUIET_NOW_MS ? { forMs: minutes * 60_000 } : {}) };
  };

  const notesAt = asked((words) => ONLY_NOTES.test(words));
  if (notesAt !== undefined) {
    const scope = scopeOf(notesAt);
    return FOR_NOW.test(scope) ? quiet(false, scope) : { command: 'only_notes', named };
  }
  const hushAt = asked(
    (words) => STRICT.test(words) || MIND.test(words),
    (words) => LOOSE.test(words),
  );
  if (hushAt !== undefined) {
    const scope = scopeOf(hushAt);
    return quiet(named && LASTS.test(scope), scope);
  }
  const calledAt = called(WITH_NAME);
  if (calledAt !== undefined) return quiet(false, scopeOf(calledAt));
  // Only with its name: "you can speak now" is said to anybody.
  if (!parts.some(({ near }) => near) && called(AGAIN) !== undefined) return { command: 'speak_again', named };
  return undefined;
}

/**
 * The unfinished start of a named order at the end of a turn: only the assistant's name ("Desk,", "Marlow."), or the
 * name followed by an unfinished request ("Marlow, can you please", "Marlow, be"). When the same speaker finishes the
 * order in the next breath, the two are read together as one named order.
 */
export function orderLeadIn(
  text: string,
  { receptionistName, people = [] }: Pick<QuietContext, 'receptionistName' | 'people'>,
): string | undefined {
  const own = ownNames(receptionistName);
  const others = people.map(plain).filter((name) => name !== '' && !own.includes(name));
  const theirs = new Set(others.flatMap((name) => [name, name.split(' ')[0] ?? '']));
  const whole = plain(receptionistName);
  const misheard = (part: string): string | undefined => {
    const words = part.split(' ');
    const word = words.find((_, at) => !ONLY_FILLER.test(words.slice(0, at + 1).join(' ')));
    return word !== undefined &&
      !theirs.has(word) &&
      [whole, whole.split(' ')[0] ?? ''].some((name) => nearlyNamed(word, name))
      ? word
      : undefined;
  };
  const parts = partsOf(text).map(({ part, raw, at }) => {
    const name = own.find((one) => holds(part, one));
    const near = name ?? misheard(part);
    const words = near === undefined ? part : ` ${part} `.replace(` ${near} `, ' ').trim();
    return { words, named: near !== undefined, raw, at };
  });
  let from = -1;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i]?.named) {
      from = i;
      break;
    }
  }
  if (from < 0) return undefined;
  const tail = parts.slice(from);
  const ok = tail.every(({ words, named: here }, index) => {
    if (words === '' || ONLY_FILLER.test(words)) return true;
    // The unfinished phrasing ("can you please", "be") may appear in the named part or right after it, as the end.
    return (here || index === tail.length - 1) && LEAD_PART.test(words);
  });
  if (!ok) return undefined;
  const start = tail[0]?.at ?? 0;
  return (
    text
      .slice(start, READ_MAX_CHARS)
      .trim()
      .replace(/[.,;:!?…]+$/, '')
      .trim() || undefined
  );
}

export interface LiveOrder {
  /** The complete named quieting order found before the rest of the live caption. */
  order: string;
  /** How many plain words of `text` the order covers, so a growing row will not fire it again. */
  endWordCount: number;
}

/**
 * A complete named quieting order already finished inside a caption still being written ("Marlow, be quiet. Riley, ..."),
 * where the speaker has moved on to unrelated words without pausing. Never matches `speak_again`.
 */
export function liveOrderIn(
  text: string,
  ctx: Pick<QuietContext, 'receptionistName' | 'people'>,
): LiveOrder | undefined {
  const sliced = text.slice(0, READ_MAX_CHARS);
  const rawParts = Array.from(sliced.matchAll(/([^.,;:!?\n]+)([.,;:!?\n]*)/g), (match) => ({
    raw: match[0],
    part: plain(match[1] ?? ''),
    goesOn: !/[.!?\n]/.test(match[2] ?? ''),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  })).filter(({ part }) => part !== '');
  const liveQuiet = (candidate: string): SaidCommand | undefined => {
    const found = commandIn(candidate, { ...ctx, justSpoke: false });
    return found !== undefined && found.named && found.command !== 'speak_again' ? found : undefined;
  };
  for (let i = 0; i < rawParts.length - 1; i += 1) {
    const here = rawParts[i];
    const next = rawParts[i + 1];
    if (!here || !next) continue;
    // Wait while the speaker may still be adding filler or a duration ("for two", "for the rest of the call").
    if (ONLY_FILLER.test(next.part) || ONLY_DURATION.test(next.part) || DURATION_START.test(next.part)) continue;
    const rest = rawParts.slice(i + 1);
    const restWords = rest.reduce((sum, one) => sum + one.part.split(' ').length, 0);
    // After a comma (no sentence stop), wait until at least two unrelated words follow and not a tag question.
    if (here.goesOn && (restWords < 2 || TAG_QUESTION.test(next.part))) continue;
    const prefix = sliced.slice(0, here.end).trim();
    const matched = liveQuiet(prefix);
    if (matched === undefined) continue;
    // Trim earlier unrelated clauses from the front of the row so `order` holds only the command itself.
    let order = prefix;
    for (let s = 1; s <= i; s += 1) {
      const from = rawParts[s];
      if (!from) break;
      const trimmed = sliced.slice(from.start, here.end).trim();
      const kept = liveQuiet(trimmed);
      if (kept !== undefined && kept.command === matched.command && kept.forMs === matched.forMs) order = trimmed;
    }
    return { order, endWordCount: plain(prefix).split(' ').filter(Boolean).length };
  }
  // Unpunctuated run-on caption ("Marlow be quiet Riley we need to talk ..."): only when the whole text already reads as a named quiet order.
  const whole = liveQuiet(sliced);
  if (whole !== undefined) {
    const words = plain(sliced).split(' ').filter(Boolean);
    for (let k = 2; k <= words.length - 4; k += 1) {
      const tail = words.slice(k).join(' ');
      if (DURATION_START.test(tail) || PHRASE_CONT.test(tail)) continue;
      const prefix = words.slice(0, k).join(' ');
      const cut = liveQuiet(prefix);
      if (cut !== undefined && cut.command === whole.command && cut.forMs === whole.forMs)
        return { order: prefix, endWordCount: k };
    }
  }
  return undefined;
}

/** Collapse immediate repeated words ("be be quiet" -> "be quiet"). */
const collapseRepeats = (words: string): string => words.replace(/\b(\p{L}+)(?: \1)+\b/gu, '$1');

/** What was said, part by part, each plain; `goesOn`: no sentence ends after it. */
function partsOf(text: string): { part: string; goesOn: boolean; question: boolean; raw: string; at: number }[] {
  const raw = Array.from(text.slice(0, READ_MAX_CHARS).matchAll(/([^.,;:!?\n]+)([.,;:!?\n]*)/g), (match) => ({
    part: collapseRepeats(plain(match[1] ?? '')),
    goesOn: !/[.!?\n]/.test(match[2] ?? ''),
    question: /\?/.test(match[2] ?? ''),
    raw: match[0].trim(),
    at: match.index ?? 0,
  })).filter(({ part }) => part !== '');
  const merged: typeof raw = [];
  for (const item of raw) {
    const prev = merged.at(-1);
    // "Marlow, Marlow, be quiet." or "Marlow, please, be, be quiet.": a repeated word across a comma is a stutter.
    if (
      prev !== undefined &&
      prev.goesOn &&
      !prev.part.includes(' ') &&
      (item.part === prev.part || item.part.startsWith(`${prev.part} `))
    ) {
      merged[merged.length - 1] = item;
    } else {
      merged.push(item);
    }
  }
  return merged;
}

/** How many of `wanted` stand in `words` in their order. */
function inOrder(words: readonly string[], wanted: readonly string[]): number {
  let row = new Array<number>(wanted.length + 1).fill(0);
  for (const word of words) {
    const next = [0];
    for (let i = 1; i <= wanted.length; i += 1)
      next[i] = word === wanted[i - 1] ? (row[i - 1] ?? 0) + 1 : Math.max(row[i] ?? 0, next[i - 1] ?? 0);
    row = next;
  }
  return row[wanted.length] ?? 0;
}

/**
 * Whose caption has these words, when exactly one person's does. The page's own recognizer writes them a little
 * differently, so most of them are enough, but it has to be the whole of what was said to the assistant: beside its
 * name, or, where the name was written as something else, as the end of the caption. That it may speak again counts
 * with the name only.
 */
export function captionOf(
  rows: readonly { speaker?: string; text: string }[],
  text: string,
  receptionistName: string,
): string | undefined {
  const own = new Set(ownNames(receptionistName).flatMap((name) => name.split(' ')));
  const isName = (word: string) => own.has(word) || nearlyNamed(word, plain(receptionistName).split(' ')[0] ?? '');
  /** The words without its name, and between which of them the name stood. */
  const read = (line: string) => {
    const words: string[] = [];
    const names: number[] = [];
    const normalized = collapseRepeats(plain(line)).replace(
      /\b(be|stay|keep) ((?:(?:completely|totally|a bit|very|more|really) )?)quite\b/g,
      '$1 $2quiet',
    );
    for (const word of normalized.split(' ').filter(Boolean))
      if (isName(word)) names.push(words.length);
      else words.push(word);
    return { words, names };
  };
  const { words: wanted, names: called } = read(text);
  if (wanted.length === 0) return undefined;
  const lifts = AGAIN.test(wanted.join(' '));
  const enough = wanted.length < 3 ? wanted.length : Math.ceil(wanted.length * 0.7);
  const has = (caption: string): boolean => {
    const { words, names } = read(caption);
    // The recognizers may differ by a word more or less.
    const lengths = wanted.length < 3 ? [wanted.length] : [wanted.length, wanted.length - 1, wanted.length + 1];
    return words.some((_, from) =>
      lengths.some((length) => {
        const to = from + length;
        if (to > words.length || inOrder(words.slice(from, to), wanted) < enough) return false;
        if (
          called.length > 0 &&
          names.some(
            (at) => (at >= from && at <= to) || (at < from && ONLY_FILLER.test(words.slice(at, from).join(' '))),
          )
        )
          return true;
        const ends = to === words.length;
        return called.length === 0 ? ends && (from === 0 || wanted.length >= 3) : ends && wanted.length >= 3 && !lifts;
      }),
    );
  };
  const found = new Set<string>();
  for (const { speaker, text: caption } of rows) {
    // The assistant's own words stand under "You".
    if (!speaker || /^you(?:\s*\(.*\))?$/i.test(speaker)) continue;
    if (has(caption)) found.add(speaker);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * Whose caption contains an unfinished lead-in ("Marlow.", "Desk,", "Marlow, can you please"), when exactly one
 * person's does. Falls back to matching the assistant's name when the lead-in has no other words.
 */
export function leadCaptionOf(
  rows: readonly { speaker?: string; text: string }[],
  text: string,
  receptionistName: string,
): string | undefined {
  const byWords = captionOf(rows, text, receptionistName);
  if (byWords !== undefined) return byWords;
  const own = new Set(ownNames(receptionistName).flatMap((name) => name.split(' ')));
  const isName = (word: string) => own.has(word) || nearlyNamed(word, plain(receptionistName).split(' ')[0] ?? '');
  const parts = plain(text).split(' ').filter(Boolean);
  if (parts.length === 0 || !parts.some(isName)) return undefined;
  if (parts.some((word) => !isName(word) && !ONLY_FILLER.test(word))) return undefined;
  const found = new Set<string>();
  for (const { speaker, text: caption } of rows) {
    if (!speaker || /^you(?:\s*\(.*\))?$/i.test(speaker)) continue;
    if (plain(caption).split(' ').filter(Boolean).some(isName)) found.add(speaker);
  }
  return found.size === 1 ? [...found][0] : undefined;
}
