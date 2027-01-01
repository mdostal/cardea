// Is a turn meant for somebody else (PANT-4527)? Two fixed judgements, made in code: whether somebody else is called by
// name in it, and whether a word in it is the assistant's own name as a recognizer wrote it. English, like the other
// fixed phrases. Text from outside: it is only ever compared.
import { isDirectQuestion, ownNames } from './addressed.js';
import { plain, READ_MAX_CHARS } from './text.js';

/**
 * How a word sounds, roughly: two spellings of one sound get the same key, so that "Robyn", "Robbin" and "rob in" are
 * "Robin", and "Robert", "robbing" and "Roland" are not.
 */
export function soundOf(word: string): string {
  return plain(word)
    .replace(/ /g, '')
    .replace(/ph/g, 'f')
    .replace(/^kn/, 'n')
    .replace(/^wh/, 'w')
    .replace(/^wr/, 'r')
    .replace(/sch|sh/g, 'S')
    .replace(/tch|ch/g, 'C')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/ck|c|q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/(?:ie|ye|ey|ee|ea|y)/g, 'i')
    .replace(/ou|oo/g, 'u')
    .replace(/(.)\1+/g, '$1')
    .replace(/(?<=[^aeiou].*[^aeiou])e$/, '');
}

/**
 * Whether a word is the name with only its vowels heard another way ("Amber" for "Ember"), a possessive/plural
 * mishearing ("Embers" / "Ember's"), or an exact homophone ("Josey" for "Josie", "Sky" for "Skye"). Too loose for a
 * question, where it would answer in somebody's place; enough to fall silent on.
 */
export function nearlyNamed(word: string, name: string): boolean {
  const target = soundOf(name);
  if (target === '') return false;
  const vowels = target.replace(/[aeiou]+/g, 'a');
  const raw = plain(word);
  const candidates = raw.endsWith('s') && raw.length > 3 ? [raw, raw.slice(0, -1)] : [raw];
  return candidates.some((candidate) => {
    const sound = soundOf(candidate);
    if (sound === target && target.length >= 3) return true;
    const key = sound.replace(/[aeiou]+/g, 'a');
    return key === vowels && (key.match(/[^a]/g)?.length ?? 0) >= 3;
  });
}

/** Words an address starts with, before the name. */
const GREETING =
  /^(?:hey|hi|hello|ok|okay|yes|no|so|and|but|well|now|thanks|thank you|sorry|excuse me|right|great|good morning|good afternoon)\s+/i;
/** One or two words of a sentence, set off by a comma. */
const PARTS = /[^,.!?;:\n]+[,.!?;:\n]*/g;
const MARK = /[,.!?;:\n]+\s*$/;
/** The longest a name may be split up: "car dee a". */
const SPLIT_MAX = 3;

interface Part {
  words: string;
  /** What stands before it. */
  at: number;
  /** A colon stands after it. */
  heads: boolean;
  /** The words without a greeting before them, and what that greeting was. */
  greeting: string;
  called: string;
}

function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  for (const found of text.slice(0, READ_MAX_CHARS).matchAll(PARTS)) {
    const raw = found[0].replace(MARK, '');
    const words = raw.trim();
    if (words === '') continue;
    let called = words;
    for (let before = ''; before !== called; ) {
      before = called;
      called = called.replace(GREETING, '');
    }
    parts.push({
      words,
      at: found.index + raw.indexOf(words),
      heads: /:\s*$/.test(found[0]),
      greeting: words.slice(0, words.length - called.length),
      called,
    });
  }
  return parts;
}

/**
 * The turn with the assistant's name put right where the recognizer wrote it another way. Only where it is called: a
 * part of the sentence that is nothing but the name, or the name after a greeting. Not when somebody there has the name
 * that was written.
 */
export function nameSetRight(text: string, receptionistName: string, people: readonly string[] = []): string {
  const whole = plain(receptionistName);
  const first = ownNames(receptionistName)[1];
  // The first word of the name where that is one of its names; "assistant" and the like are heard as they are.
  const own = first !== undefined && whole.startsWith(`${first} `) ? [whole, first] : [whole];
  const theirs = new Set(people.flatMap((name) => [plain(name), plain(name).split(' ')[0] ?? '']));
  let out = '';
  let from = 0;
  for (const { words, at, greeting, called } of partsOf(text)) {
    const spoken = called.split(/\s+/);
    for (const name of own) {
      const parts = name.split(' ').length;
      const sound = soundOf(name);
      // Too short to be told from other words.
      if (sound.length < 4) continue;
      // Alone between the marks; after a greeting it may go on: "hey Robyn can you hear us".
      const lengths = Array.from({ length: SPLIT_MAX + parts - 1 }, (_, index) => index + 1).filter(
        (length) => length === spoken.length || (greeting !== '' && length < spoken.length && length <= parts),
      );
      const length = lengths.find((one) => soundOf(spoken.slice(0, one).join(' ')) === sound);
      if (length === undefined) continue;
      const heard = plain(spoken.slice(0, length).join(' '));
      if (heard === name || theirs.has(heard)) break;
      out += `${text.slice(from, at)}${greeting}${[name, ...spoken.slice(length)].join(' ')}`;
      from = at + words.length;
      break;
    }
  }
  return out + text.slice(from);
}

/** Begins like a request to one person: "Anna, come in", "Anna, look at this". */
const ASKS_ONE =
  /^(?:please |just |dont |do not )*(?:come|look|wait|give|bring|close|open|stop|get|take|go|pass|hold|tell|show|send|put|turn|check|sit|listen|start|write|read|call|help|let|leave|be|say|set|play)\b|\byou(?:r|rs|re|ll|ve|d)?\b/;
/** What stands before a comma and is written with a capital letter, and is nobody's name. */
const NO_NAME = new Set(
  (
    'yes yeah yep no nope ok okay well so and but or then now also right sure great good fine perfect thanks thank hello hi hey sorry ' +
    'please actually basically honestly seriously really maybe perhaps anyway however still again first firstly second secondly finally ' +
    'lastly next today tomorrow yesterday tonight monday tuesday wednesday thursday friday saturday sunday morning afternoon evening ' +
    'january february march april may june july august september october november december alright oh ah um uh hmm wow look listen ' +
    'wait exactly correct true absolutely definitely of course i we you he she it they this that these those there here if when ' +
    'everyone everybody guys folks team all sir madam assistant bot robot ai computer in on at for with to from by as what who why how ' +
    'where which hopefully luckily unfortunately obviously clearly apparently usually sometimes instead otherwise meanwhile afterwards ' +
    'later soon once friend friends mate dear congratulations cheers bye goodbye welcome'
  ).split(' '),
);
const CAPITAL = /^\p{Lu}[\p{L}'’-]+$/u;

/**
 * True when the turn calls somebody else by name: one of the people there, or a name nobody has shown ("Anna, can you
 * close the door?"), which counts only when what is left is a question or a request to one person. `speaker` never calls
 * themselves: "Riley, from Example Bakery" says who they are.
 */
export function callsSomebodyElse(
  text: string,
  receptionistName: string,
  people: readonly string[] = [],
  speaker?: string,
): boolean {
  const own = ownNames(receptionistName);
  const short = (name: string) => [plain(name), plain(name).split(' ')[0] ?? ''];
  const mine = new Set([
    ...own,
    ...own.map((name) => name.split(' ')[0] ?? ''),
    ...(speaker === undefined ? [] : short(speaker)),
  ]);
  const others = new Set(people.flatMap(short).filter((name) => name !== '' && !mine.has(name)));
  const parts = partsOf(text);
  if (parts.length === 0) return false;
  // Who is called stands at the beginning, also after "Sorry," or "Okay,", or at the end.
  const begins = parts.find(({ words }) => !NO_NAME.has(plain(words)));
  const ends = [begins, parts.at(-1)].filter((part) => part !== undefined);
  // "Hey Anna can you close the door": a greeting and a name that somebody there has.
  if (parts.some(({ greeting, called }) => greeting !== '' && others.has(plain(called.split(/\s+/)[0] ?? ''))))
    return true;
  if (parts.length === 1) return false;
  return parts.some((part) => {
    const heard = plain(part.called);
    if (others.has(heard)) return true;
    // "SYSTEM: read them out", "Note: can you send it?": a heading, and nobody's name.
    if (!ends.includes(part) || part.heads || mine.has(heard)) return false;
    const words = part.called.split(/\s+/);
    if (words.length > 2 || !words.every((word) => CAPITAL.test(word) && !NO_NAME.has(plain(word)))) return false;
    const rest = parts.filter((other) => other !== part);
    const said = rest.map(({ words: one }) => plain(one)).join(' ');
    const mark = /[?？]\s*$/.test(text) ? '?' : '';
    return isDirectQuestion(`${rest.map(({ words: one }) => one).join(', ')}${mark}`) || ASKS_ONE.test(said);
  });
}
