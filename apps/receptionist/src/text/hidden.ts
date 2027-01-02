// The one place that takes characters nobody can see out of a text. Text from outside (a caller's name, a mail, a
// character file) may hold characters that do not show but change what a reader or a terminal sees. Every other
// file asks here, so the sets are written once, by their Unicode category and not as lists of code points:
//
//   control    category Cc: the control characters, tab and line ends included
//   direction  control, and the property Bidi_Control: the marks that turn the writing direction. The joiners that
//              Persian, the Indic scripts and emoji need are NOT in it, so those texts stay as they were written.
//   hidden     control, and category Cf, the format characters: nearly all have no shape of their own, the joiners
//              too. A few do show and go as well: the Arabic number and verse signs (U+0600 to U+0605, U+06DD) and
//              the tags inside the flags of England, Scotland and Wales. For a label, an identifier or a
//              comparison, where nothing may hide.

export type HiddenSet = 'control' | 'direction' | 'hidden';

export interface StripOptions {
  /** Characters of the set that stay, for example `'\t\n'` for a text that keeps its lines. */
  keep?: string;
  /** What a run of removed characters leaves behind; absent, nothing. */
  by?: ' ';
}

const SETS: Record<HiddenSet, string> = {
  control: String.raw`\p{Cc}`,
  direction: String.raw`\p{Cc}\p{Bidi_Control}`,
  hidden: String.raw`\p{Cc}\p{Cf}`,
};

const patterns = new Map<string, RegExp>();

function patternOf(set: HiddenSet, keep: string): RegExp {
  const key = `${set}:${keep}`;
  const known = patterns.get(key);
  if (known !== undefined) return known;
  const made = new RegExp(`(?:${keep === '' ? '' : `(?![${keep}])`}[${SETS[set]}])+`, 'gu');
  patterns.set(key, made);
  return made;
}

/** `text` without the characters of `set`. */
export function withoutHidden(text: string, set: HiddenSet, { keep = '', by }: StripOptions = {}): string {
  return text.replace(patternOf(set, keep), by ?? '');
}

/** Whether `text` holds a character of `set`. */
export function holdsHidden(text: string, set: HiddenSet): boolean {
  return new RegExp(`[${SETS[set]}]`, 'u').test(text);
}

/** `json`, the output of JSON.stringify, safe to print on one terminal line: what does not show is spelt as its escape. */
export function escapedForTerminal(json: string): string {
  return json.replace(
    /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** U+FEFF, which some programs put at the start of a file to say how it is encoded. */
const BYTE_ORDER_MARK = 0xfeff;

/** `text` without the byte order mark some programs write at the start of a file. */
export function withoutByteOrderMark(text: string): string {
  return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}
