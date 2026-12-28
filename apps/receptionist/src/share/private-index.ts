// Layer 3 of the lesson checker (s23-private-index, docs/plan.md section 3.3 of cardea-s23-improve-for-others): the
// install's own private data, compared in code. At share time install-index.ts reads everything the install keeps
// into a `PrivateIndex`, in memory only; a lesson that holds an indexed word, an indexed run of words or an indexed
// number is refused. This module is pure and imports no store, so scripts/lesson-check.mjs can load the checker from
// its source; the repository side runs without an index (it has no install).
//
// The fold and the split are those of the improvement loop (`words()`, `holdsCallerWords` and `sealedLeak` in
// apps/receptionist/src/core/improve.ts: NFKC, lower case, split on anything that is not a letter or a digit, runs of
// 4), with accents also dropped, so "Zoë" and "Zoe" are the same word. Common English words are left out of the word
// layer only: "please" does not block, "Halvorsen" does. A refusal names the field and the rule, never the matched
// text.
import { isCommonWord } from './common-words.js';
import { PLACEHOLDERS, type Refusal } from './lesson.js';

/** How many words in a row make a run: the same as `CALLER_RUN` of the improvement loop. */
export const RUN_LENGTH = 4;
/** A stored value of at most this many words is a name, a title, a label or an address: each of its words is indexed. */
export const SHORT_VALUE_WORDS = 6;
/** A digit run this long or longer in stored text is a phone number or the like. */
export const NUMBER_DIGITS = 7;
/** Numbers are compared on windows of this many digits, so a lesson holding part of one is refused too. */
export const NUMBER_WINDOW = 4;

export interface PrivateIndex {
  /** Folded words that are not common words. */
  readonly words: ReadonlySet<string>;
  /** Folded runs of `RUN_LENGTH` words, joined by one space. */
  readonly runs: ReadonlySet<string>;
  /** Windows of `NUMBER_WINDOW` digits of every stored number. */
  readonly numbers: ReadonlySet<string>;
}

/** An index, or why it could not be built; without one every lesson is refused. The reason holds no path or text. */
export type PrivateIndexResult = { ok: true; index: PrivateIndex } | { ok: false; reason: string };

/** The words of `text`: accents dropped, lower case, split on anything that is not a letter or a digit. */
export function foldedWords(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function runsOf(words: readonly string[]): string[] {
  const runs: string[] = [];
  for (let i = 0; i + RUN_LENGTH <= words.length; i += 1) runs.push(words.slice(i, i + RUN_LENGTH).join(' '));
  return runs;
}

function windowsOf(digits: string): string[] {
  const windows: string[] = [];
  for (let i = 0; i + NUMBER_WINDOW <= digits.length; i += 1) windows.push(digits.slice(i, i + NUMBER_WINDOW));
  return windows;
}

const PHONE_LIKE = /\+?\d[\d\s().\-–—/]*\d/g;
/** A stored date or time (every row has one): not a number of anyone's, and left out so it cannot refuse lessons. */
const DATE_TIME = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;

/** Collects an index from stored text. Nothing it is given is kept other than the folded sets. */
export class PrivateIndexBuilder {
  private readonly words = new Set<string>();
  private readonly runs = new Set<string>();
  private readonly numbers = new Set<string>();

  /** A stored value: its words when it is short, its runs and its numbers. */
  addValue(text: string): void {
    const words = foldedWords(text);
    if (words.length <= SHORT_VALUE_WORDS) this.addWordList(words);
    for (const run of runsOf(words)) this.runs.add(run);
    this.addNumbersOf(text);
  }

  /** A person's or a business's own text (a memory entry, persona text): every word, its runs and its numbers. */
  addOwnText(text: string): void {
    const words = foldedWords(text);
    this.addWordList(words);
    for (const run of runsOf(words)) this.runs.add(run);
    this.addNumbersOf(text);
  }

  private addWordList(words: readonly string[]): void {
    for (const word of words) if (!/\p{N}/u.test(word) && !isCommonWord(word)) this.words.add(word);
  }

  private addNumbersOf(text: string): void {
    for (const match of text.replace(DATE_TIME, ' ').matchAll(PHONE_LIKE)) {
      const digits = match[0].replace(/\D/g, '');
      if (digits.length >= NUMBER_DIGITS) for (const window of windowsOf(digits)) this.numbers.add(window);
    }
  }

  build(): PrivateIndex {
    return { words: new Set(this.words), runs: new Set(this.runs), numbers: new Set(this.numbers) };
  }
}

const PLACEHOLDER = new RegExp(`\\{(?:${PLACEHOLDERS.join('|')})\\}`, 'g');
const SPELLED: Readonly<Record<string, string>> = {
  zero: '0',
  oh: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
};

/** The words of a lesson field in pieces: a placeholder ends a piece, so no run spans one. */
function piecesOf(text: string): string[][] {
  return text
    .split(PLACEHOLDER)
    .map(foldedWords)
    .filter((piece) => piece.length > 0);
}

/** Every digit of a field in order, spelled-out digits included, whatever stands between them. */
function digitsOf(text: string): string {
  return foldedWords(text)
    .map((word) => (/^\d+$/.test(word) ? word : (SPELLED[word] ?? '')))
    .join('');
}

/** The layer 3 refusals of one text field, each rule once. */
export function privateRefusals(field: string, text: string, index: PrivateIndex): Refusal[] {
  const pieces = piecesOf(text);
  const refused: Refusal[] = [];
  if (pieces.some((piece) => piece.some((word) => index.words.has(word))))
    refused.push({ layer: 'private', field, rule: 'word' });
  if (pieces.some((piece) => runsOf(piece).some((run) => index.runs.has(run))))
    refused.push({ layer: 'private', field, rule: 'run' });
  if (windowsOf(digitsOf(text)).some((window) => index.numbers.has(window)))
    refused.push({ layer: 'private', field, rule: 'number' });
  return refused;
}

/**
 * The runs that span two text fields read in order (a transcript line split over two lessons of one file). Runs
 * inside one field are left to `privateRefusals`.
 */
export function acrossRefusals(texts: readonly string[], index: PrivateIndex): Refusal[] {
  for (let i = 0; i + 1 < texts.length; i += 1) {
    const end = piecesOf(texts[i] as string).at(-1) ?? [];
    const start = piecesOf(texts[i + 1] as string)[0] ?? [];
    const tail = end.slice(-(RUN_LENGTH - 1));
    const head = start.slice(0, RUN_LENGTH - 1);
    const joined = [...tail, ...head];
    for (let j = 0; j + RUN_LENGTH <= joined.length; j += 1) {
      // Only runs that take words from both sides.
      if (j >= tail.length || j + RUN_LENGTH <= tail.length) continue;
      if (index.runs.has(joined.slice(j, j + RUN_LENGTH).join(' ')))
        return [{ layer: 'private', field: 'lessons', rule: 'run_across' }];
    }
  }
  return [];
}
