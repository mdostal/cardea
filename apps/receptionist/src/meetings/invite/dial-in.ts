// Dial-in numbers and the digits that follow them (j3-invite-parser, plan
// section 4.8). Extraction keys on number shapes first and labels second:
//
// 1. A number followed directly by pauses and digits, as in a `tel:` address or
//    a "one tap" line (`+1 303 555 0100,,123456789#,,,,*123456#`): the number and
//    that digit string, exactly as written, pauses normalised.
// 2. Any other number written with a leading plus: the meeting id and the
//    numeric passcode are taken from their labels in the same text and put
//    together by the platform's digit template.
//
// A number needs a leading plus (or `tel:+`); a number written in national form
// is not read, because its country would be a guess. The digit string holds
// only `0-9`, `*`, `#` and the pause mark `,`.
import type { InvitePlatform } from './links.js';
import { toE164 } from './number-policy.js';

/** The pause mark in a digit string. `;`, `p` and `w` in an invitation become this. */
export const PAUSE = ',';
/** The longest digit string kept, pauses included. */
export const MAX_DIGITS = 64;

/** A dial-in number in E.164 and the digits to send after the call is answered. */
export interface DialIn {
  e164: string;
  digits: string;
}

export const DIGITS_SHAPE = /^[0-9*#,]{1,64}$/;

/** Normalises a written digit string (spaces dropped, pause letters to `,`), or undefined when it holds anything else. */
export function normaliseDigits(raw: string): string | undefined {
  if (raw.length > MAX_DIGITS * 2) return undefined;
  let out = '';
  for (const ch of raw) {
    if (ch === ' ' || ch === '-' || ch === '.') continue;
    if (ch === ';' || ch === 'p' || ch === 'P' || ch === 'w' || ch === 'W') out += PAUSE;
    else out += ch;
  }
  return DIGITS_SHAPE.test(out) && /[0-9]/.test(out) ? out : undefined;
}

/**
 * How a platform's bridge takes the meeting id and the numeric passcode, as its
 * own one-tap lines write them. Data, one line per platform.
 */
export const DIGIT_TEMPLATES: Readonly<Record<InvitePlatform, (id: string, passcode?: string) => string>> =
  Object.freeze({
    zoom: (id, passcode) => (passcode ? `${id}#,,,,*${passcode}#` : `${id}#`),
    google_meet: (id) => `${id}#`,
    teams: (id) => `${id}#`,
    webex: (id, passcode) => (passcode ? `${id}#,,${passcode}#` : `${id}##`),
    unknown: (id, passcode) => (passcode ? `${id}#,,${passcode}#` : `${id}#`),
  });

/** Labels of the meeting id, most specific first. */
export const ID_LABELS = Object.freeze([
  'phone conference id',
  'conference id',
  'access code',
  'webinar id',
  'meeting id',
  'meeting number',
  'pin',
]);
/** Labels of a numeric passcode, most specific first. */
export const PASSCODE_LABELS = Object.freeze(['numeric passcode', 'numeric password', 'passcode', 'password']);

// A number with a leading plus and the separators invitations use; one bounded quantifier.
const NUMBER = /(?:tel:)?\+\d[\d ().-]{5,24}\d/gi;
// What follows a number in a one-tap line or a tel: address: a pause, then digits and pauses.
const TAIL = /[,;][0-9*#,;pw]{0,63}/iy;

function isLetterOrDigit(ch: string | undefined): boolean {
  return ch !== undefined && /[a-z0-9]/i.test(ch);
}

/** The digits after the first label of `labels` that is followed by 4 to 16 digits, or undefined. */
export function labelledCode(text: string, labels: readonly string[]): string | undefined {
  const lower = text.toLowerCase();
  for (const label of labels) {
    let from = 0;
    for (let guard = 0; guard < 200; guard += 1) {
      const at = lower.indexOf(label, from);
      if (at < 0) break;
      from = at + label.length;
      if (isLetterOrDigit(lower[at - 1]) || isLetterOrDigit(lower[from])) continue;
      let i = from;
      let skipped = 0;
      while (i < lower.length && skipped < 6 && ' \t:#.-'.includes(lower.charAt(i))) {
        i += 1;
        skipped += 1;
      }
      let digits = '';
      let read = 0;
      while (i < lower.length && read < 30 && /[0-9 ]/.test(lower.charAt(i))) {
        if (lower.charAt(i) !== ' ') digits += lower.charAt(i);
        i += 1;
        read += 1;
      }
      // "7x9Yz2" is not a numeric code; "812 3456 7890 Passcode" is.
      if (/[a-z]/.test(lower.charAt(i)) && lower.charAt(i - 1) !== ' ') continue;
      if (digits.length >= 4 && digits.length <= 16) return digits;
    }
  }
  return undefined;
}

/**
 * The dial-ins written in `text`: first every number with its own digits (tel:
 * and one-tap forms), then every other number with the labelled id and
 * passcode put together by `platform`'s template. Text order within each group.
 */
export function findDialIns(text: string, platform: InvitePlatform): DialIn[] {
  const withDigits: DialIn[] = [];
  const plain: string[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const e164 = toE164(match[0].replace(/^tel:/i, ''));
    if (!e164) continue;
    TAIL.lastIndex = (match.index ?? 0) + match[0].length;
    const tail = TAIL.exec(text);
    const digits = tail ? normaliseDigits(tail[0]) : undefined;
    if (digits) withDigits.push({ e164, digits });
    else plain.push(e164);
  }
  const out = [...withDigits];
  if (plain.length > 0) {
    const id = labelledCode(text, ID_LABELS);
    if (id) {
      const digits = normaliseDigits(DIGIT_TEMPLATES[platform](id, labelledCode(text, PASSCODE_LABELS)));
      if (digits) for (const e164 of plain) out.push({ e164, digits });
    }
  }
  return out;
}

/** A structured conference entry of kind `phone`: its number and, when given, its digits. */
export function dialInFromEntry(
  value: string,
  digits: string | undefined,
  platform: InvitePlatform,
): DialIn | undefined {
  if (value.length > 256) return undefined;
  const fromValue = findDialIns(value, platform)[0];
  if (digits !== undefined) {
    const own = normaliseDigits(digits);
    const e164 = fromValue?.e164 ?? toE164(value.replace(/^tel:/i, ''));
    return own && e164 ? { e164, digits: own } : undefined;
  }
  if (fromValue) return fromValue;
  return undefined;
}
