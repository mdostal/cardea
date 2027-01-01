// What a meeting turn could be, by the languages the receptionist speaks (PANT-3314). Captions write a burst of
// noise as a few letters of another script, and a person who speaks another language comes out in that script
// too. The script alone cannot tell them apart: the transcriber's confidence can, when it gives one, and a
// second turn in the same script says it is a person. Pure: text and settings in, a judgement out.
import { clauses, plain, READ_MAX_CHARS } from './text.js';

/** The writing systems told apart; a letter in none of them is `other`. Japanese and Chinese count as one. */
export type Script =
  'latin' | 'cyrillic' | 'greek' | 'cjk' | 'hangul' | 'arabic' | 'hebrew' | 'devanagari' | 'thai' | 'other';

const SCRIPTS: readonly (readonly [Script, RegExp])[] = [
  ['latin', /\p{Script=Latin}/u],
  ['cyrillic', /\p{Script=Cyrillic}/u],
  ['greek', /\p{Script=Greek}/u],
  ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ['hangul', /\p{Script=Hangul}/u],
  ['arabic', /\p{Script=Arabic}/u],
  ['hebrew', /\p{Script=Hebrew}/u],
  ['devanagari', /\p{Script=Devanagari}/u],
  ['thai', /\p{Script=Thai}/u],
];

const LATIN = new Set(
  'en de fr es it pt nl sv da no nb nn fi is pl cs sk sl hr bs ro hu tr et lv lt sq ga cy eu ca gl mt lb id ms tl fil vi sw af zu xh yo ha so uz az'.split(
    ' ',
  ),
);
const WRITTEN_IN: Readonly<Record<string, Script>> = {
  ru: 'cyrillic',
  uk: 'cyrillic',
  be: 'cyrillic',
  bg: 'cyrillic',
  mk: 'cyrillic',
  sr: 'cyrillic',
  kk: 'cyrillic',
  ky: 'cyrillic',
  mn: 'cyrillic',
  tg: 'cyrillic',
  el: 'greek',
  zh: 'cjk',
  ja: 'cjk',
  yue: 'cjk',
  ko: 'hangul',
  ar: 'arabic',
  fa: 'arabic',
  ur: 'arabic',
  ps: 'arabic',
  ug: 'arabic',
  he: 'hebrew',
  yi: 'hebrew',
  hi: 'devanagari',
  mr: 'devanagari',
  ne: 'devanagari',
  sa: 'devanagari',
  th: 'thai',
};

/** The script a language code (`en`, `pt-br`) is written in; undefined for one this list does not know. */
export function scriptOfLanguage(code: string): Script | undefined {
  const base = code.trim().toLowerCase().split('-')[0] ?? '';
  return LATIN.has(base) ? 'latin' : WRITTEN_IN[base];
}

const scriptOfLetter = (letter: string): Script => SCRIPTS.find(([, letters]) => letters.test(letter))?.[0] ?? 'other';

/** The script most of the letters of `text` are in; undefined when it has no letters. */
export function scriptOf(text: string): Script | undefined {
  const counts = new Map<Script, number>();
  for (const char of text.slice(0, READ_MAX_CHARS)) {
    if (!/\p{L}/u.test(char)) continue;
    const script = scriptOfLetter(char);
    counts.set(script, (counts.get(script) ?? 0) + 1);
  }
  let most: Script | undefined;
  for (const [script, count] of counts) if (most === undefined || count > (counts.get(most) ?? 0)) most = script;
  return most;
}

/**
 * The languages the receptionist speaks in a meeting: its fixed lines are English, and with replies translated
 * it speaks the caller's language too. `any` when it takes the caller's language from what they say.
 */
export function meetingLanguages(
  translation: { translateReplies: boolean; callerLanguage: string } | undefined,
): readonly string[] | 'any' {
  if (translation?.translateReplies !== true) return ['en'];
  if (translation.callerLanguage === 'auto') return 'any';
  return translation.callerLanguage === 'en' ? ['en'] : ['en', translation.callerLanguage];
}

/** Below this the transcriber itself was not sure there were words. */
export const UNSURE_BELOW = 0.4;
/** At or above this the transcriber is sure of the words, whatever script they are in. */
export const SURE_FROM = 0.8;

/**
 * What a turn could be (PANT-3314). `unclear`: the transcriber says it was not sure of it. `other`: most of its
 * letters are in a script none of the receptionist's languages is written in; `sure` when the transcriber is
 * sure of the words anyway, so a person said them. `words` otherwise, also whenever the languages cannot tell.
 */
export type Hearing = { kind: 'words' } | { kind: 'unclear' } | { kind: 'other'; script: Script; sure: boolean };

export function hearingOf(text: string, languages: readonly string[] | 'any', confidence?: number): Hearing {
  if (confidence !== undefined && confidence < UNSURE_BELOW) return { kind: 'unclear' };
  if (languages === 'any') return { kind: 'words' };
  const spoken = languages.map(scriptOfLanguage);
  // A language it speaks that this list does not know could be written in any script.
  if (spoken.includes(undefined)) return { kind: 'words' };
  const script = scriptOf(text);
  if (script === undefined || spoken.includes(script)) return { kind: 'words' };
  return { kind: 'other', script, sure: confidence !== undefined && confidence >= SURE_FROM };
}

const NAMES = new Intl.DisplayNames(['en'], { type: 'language' });

/** A language code as people say it: `de` is "German"; the code itself when it has no name. */
export function languageName(code: string): string {
  try {
    return NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}

/** With this many words it can read, the rest of a line is left out. */
const READABLE_WORDS = 3;
/** A letter of no one script, as in "Hawaiʻi". */
const SHARED_LETTER = /[\p{Script=Common}\p{Script=Inherited}]/u;

/**
 * A line without the words in a script none of the languages is written in, when three or more words it can read
 * are left (s48-language-once): recognizers write noise into the middle of a sentence like that. Otherwise the line
 * as it is, and `hearingOf` says what it could be.
 */
export function readableOf(text: string, languages: readonly string[] | 'any'): string {
  if (languages === 'any') return text;
  const spoken = languages.map(scriptOfLanguage);
  if (spoken.includes(undefined)) return text;
  const kept: string[] = [];
  let readable = 0;
  let dropped = false;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const letters = word.match(/\p{L}/gu) ?? [];
    if (letters.every((letter) => SHARED_LETTER.test(letter) || spoken.includes(scriptOfLetter(letter)))) {
      kept.push(word);
      if (letters.length > 0) readable += 1;
      continue;
    }
    dropped = true;
    // The end of the sentence stays: it says that somebody asked, or was done.
    const mark = /[.!?？。！]$/.exec(word)?.[0];
    const last = kept.at(-1);
    if (mark && last && !/[.!?？。！]$/.test(last)) kept[kept.length - 1] = last.replace(/[,;:]$/, '') + mark;
  }
  return dropped && readable >= READABLE_WORDS ? kept.join(' ') : text;
}

// Who says which language is spoken (s48-language-once): in a meeting that is code's line, once. These find a
// sentence of the model's that says it too, and the question that code answers. English, like the fixed lines.
const LANGUAGE = `(?:${[
  ...new Set([...LATIN, ...Object.keys(WRITTEN_IN)].map((code) => plain(languageName(code)))),
  'mandarin',
  'cantonese',
  'farsi',
].join('|')})`;
/** What may follow the language: "English garden" and "the German supplier" are about something else. */
const NAMED = `${LANGUAGE}(?= (?:and|or|but|so|only|here|well|fluently|too|either|as|though|because|today|now|yet|i|at the moment|right now|at all|please|with (?:me|us|you))\\b|$)`;
const SOME_LANGUAGE =
  '(?:(?:any|no|many|all|lots of|a few|several|multiple|different|other|another|every|one|two|three|more|that|this|your|their|which) )+languages?';
const SPEAK = '(?:speak|understand|know|talk|communicate|converse|answer|reply|respond)';
const BETWEEN = '(?:(?:only|just|in|a|little|bit|of|some|both|fluent|good|you|me|us|to|with) )*';
const TONGUE = `${BETWEEN}(?:${NAMED}|${SOME_LANGUAGE}\\b)`;
const ABLE =
  '(?:(?:am|can|cant|cannot|could|do|dont|not|will|wont|only|just|also|able|unable|to|currently|still|unfortunately|really|actually|simply) )*';

const SAYS_LANGUAGE = [
  `\\b(?:i|im) ${ABLE}(?:${SPEAK}|help|assist|chat|continue) ${TONGUE}`,
  `\\bwe (?:can )?(?:only|just) ${SPEAK} ${TONGUE}`,
  `\\bmy (?:\\w+ )?languages? (?:is|are) ${LANGUAGE}\\b`,
  `\\b${LANGUAGE} is (?:the|my) (?:\\w+ )?(?:language|one) i\\b`,
  `\\b(?:im|i am) (?:only )?(?:an? )?${LANGUAGE} speaking\\b`,
].map((pattern) => new RegExp(pattern));

/** True when a sentence the receptionist would say tells which language it speaks, or does not. */
export const saysLanguage = (sentence: string): boolean =>
  clauses(sentence).some((part) => SAYS_LANGUAGE.some((pattern) => pattern.test(part)));

/** True when somebody asks the receptionist which languages it speaks, or whether it speaks one. */
export function asksWhichLanguage(text: string, receptionistName: string): boolean {
  const name = plain(receptionistName);
  const who = `(?:${['you', name, name.split(' ')[0] ?? ''].filter((word) => word !== '').join('|')})`;
  const which = new RegExp(`\\b(?:which|what) (?:other )?languages?\\b.*\\b${who} (?:${ABLE})${SPEAK}\\b`);
  const whether = new RegExp(
    `\\b(?:do|does|can|could|would|will|are) ${who} (?:(?:also|only|even|actually|really|please|able|to) )*${SPEAK} ${TONGUE}`,
  );
  return clauses(text).some((part) => which.test(part) || whether.test(part));
}
