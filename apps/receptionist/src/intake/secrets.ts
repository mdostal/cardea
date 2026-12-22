// Passwords, codes and keys somebody reads out during the setup interview (S16.93). Code takes them out
// before the transcript, the events, the model or the draft see the turn. It would rather take out too
// much: a lost half sentence is asked for again, a stored password is not undone.
import { isTokenShaped } from '../wizard/token-shape.js';

/** What stands in for something taken out. */
export const REMOVED = '[removed]';

const SECRET_WORD =
  '(?:pass ?(?:word|code|phrase)|pin(?: (?:number|code))?|(?:api|access|secret|license|licence|private) (?:key|token)|(?:access|security|login|log ?in|verification|alarm|door|gate|entry|one[- ]time) code|token|cvv|cvc)s?';
/** Words that say something about a password, not the password. */
const NOT_A_VALUE =
  '(?!\\s*(?:not|never|something|reset|changed|handled|kept|stored|required|needed|safe|secure|private|secret|in|with|only|what|why|how|who|a\\s+secret|the\\s+one\\s+thing)\\b)';
const REST = '[^\\n]*?(?=[.!?;](?:\\s|$)|$)';

/** "the password for the diary is blue horse forty two", "PIN: 4412", "my password's hunter2". */
const STATED = new RegExp(
  `(\\b${SECRET_WORD}\\b(?:\\s+(?:for|to|on|of)\\s+(?:[\\w'’-]+\\s+){0,6}?[\\w'’-]+?)?(?:\\s*[:=]\\s*|['’]?s\\s+|,?\\s+(?:(?:it|that)['’]?s|it is|is|are|was|would be)[:,]?\\s+))${NOT_A_VALUE}(\\S${REST})`,
  'gi',
);
/** "password hunter2": no verb, and what follows has a digit in it. */
const BARE = new RegExp(`(\\b${SECRET_WORD}\\s+)(?=[^\\s.,!?;]*\\d)([^\\s.,!?;]+(?:[ -]\\d[^\\s.,!?;]*)*)`, 'gi');
/** "the code is 4412": a plain code only counts with digits, and not one of the ordinary kinds. */
const CODE =
  /(\b(?<!(?:area|zip|post|postal|dress|country|dialling|dialing|source|qr|bar) )code\s+(?:is|was)[:,]?\s+)((?=[^.!?;]*\d)[^.!?;]+)/gi;
/** "hunter2 is the password". */
const BEFORE = new RegExp(
  `(?:^|(?<=\\s))(\\S*\\d\\S*)(\\s+(?:is|was)\\s+(?:the|my|our|your)\\s+(?:[\\w'’-]+\\s+){0,2}?${SECRET_WORD}\\b)`,
  'gi',
);
/** A payment card: 13 to 19 digits, in groups or not. */
const CARD = /(?<![\d+])\d(?:[ -]?\d){12,18}(?!\d)/g;
/** It was announced and the turn stops there: the next turn has it. */
const FOR = "(?:\\s+(?:for|to|on|of)\\s+(?:[\\w'’-]+\\s*){1,6}?)?";
const PAUSE = '(?:[\\s.,:…-]|\\b(?:um+|uh+|er+|erm|let me see|hang on|one second|ready)\\b)*';
const ANNOUNCED = new RegExp(`\\b${SECRET_WORD}${FOR}\\s*(?::|(?:['’]?s|,?\\s*(?:is|it['’]?s|are))\\b)${PAUSE}$`, 'i');
const ALONE = new RegExp(`^(?:(?:and|so|okay|ok|now) )*(?:the|my|our) (?:\\w+ )?${SECRET_WORD}${FOR}${PAUSE}$`, 'i');
const OFFERED = new RegExp(
  `\\b(?:let me|i['’]?ll|i will|i can|i want to|here['’]?s|here (?:is|are)|(?:write|take|note) down)\\b[^.!?]{0,40}\\b${SECRET_WORD}\\b`,
  'i',
);
const DECLINES = /\b(?:never|not|don['’]?t|do not|won['’]?t|shouldn['’]?t|can['’]?t|cannot|without)\b/i;
/** A turn this short after an announcement is the thing itself. */
const VALUE_WORDS = 10;

/** One spelled out over several turns: nothing but digits, number words and single letters. */
const SPELLED =
  /^(?:\d+|[a-z]|zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple|dash|dot|capital|and|then|hash|star|um+|uh+)$/i;
const spelled = (words: readonly string[]): boolean =>
  words.length > 1 && words.every((word) => SPELLED.test(word.replace(/[\s,.!-]+/g, '')));

const DIGIT_WORD = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)';
/** A phone number, in digits or spelled out: seven or more in a row. */
const PHONE = new RegExp(
  `(?:\\+|\\()?\\d(?:[\\s().-]*\\d){6,}|\\b(?:(?:(?:double|triple)\\s+)?${DIGIT_WORD}[\\s,-]+){6,}${DIGIT_WORD}\\b`,
  'gi',
);
export const NUMBER = '[number]';
/** `text` without phone numbers: one to forward to is entered in the setup wizard, and no draft holds it. */
export const withoutNumbers = (text: string): string => text.replace(PHONE, NUMBER);

/** What the turn before says about this one: the secret itself comes now, or the rest of it may. */
export type Expecting = 'value' | 'more' | undefined;

export interface Cleaned {
  text: string;
  /** Something was taken out. */
  removed: boolean;
  /** How the next turn has to be read. */
  next: Expecting;
}

/** `text` without the secrets in it, read as the turn before left it (`expecting`). */
export function withoutSecrets(text: string, expecting?: Expecting): Cleaned {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const question = /\?\s*$/.test(text);
  // "Two." may answer the next question; "two four" goes on with the code.
  if (expecting !== undefined && spelled(words)) return { text: REMOVED, removed: true, next: 'more' };
  if (expecting === 'value' && words.length > 0 && words.length <= VALUE_WORDS && !DECLINES.test(text) && !question) {
    return { text: REMOVED, removed: true, next: 'more' };
  }
  const out = text
    .replace(BEFORE, `${REMOVED}$2`)
    .replace(STATED, `$1${REMOVED}`)
    .replace(BARE, `$1${REMOVED}`)
    .replace(CODE, `$1${REMOVED}`)
    .replace(CARD, REMOVED)
    .split(/(\s+)/)
    .map((word) => (isTokenShaped(word) ? REMOVED : word))
    .join('');
  const removed = out !== text;
  const says = !question && !DECLINES.test(text);
  // What was taken out may have been a mere "um": the value can still come.
  const coming = says && (ANNOUNCED.test(text) || (!removed && (ALONE.test(text) || OFFERED.test(text))));
  return { text: out, removed, next: coming ? 'value' : removed ? 'more' : undefined };
}
