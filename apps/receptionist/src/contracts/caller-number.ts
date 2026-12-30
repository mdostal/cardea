// The two ends of a phone call as the operator's record keeps them (PANT-3747, D157): the number that called, or
// that it was withheld, and the line that was dialled. For the operator only: a channel hands them to the host
// beside the contact, the events layer takes them off before the conversation begins, and they never reach a
// model, an event, a log or a spoken line.
import { parsePhoneNumberFromString } from 'libphonenumber-js';

export interface PhoneEnds {
  /** The caller's number in E.164; null when no readable number came with the call. */
  from: string | null;
  /** The number that was dialled, for finding its line; it is not stored. */
  to?: string;
  /** The id of the dialled line, looked up while the call runs; never rejects. */
  line?: Promise<string | undefined>;
}

/** What is stored of them. */
export interface StoredEnds {
  from: string | null;
  line?: string;
}

/**
 * Numbers a carrier sends in place of a hidden one: they spell RESTRICTED, BLOCKED, ANONYMOUS, UNKNOWN and
 * UNAVAILABLE on a phone's keys. One of them reads as a possible number, so they are named.
 */
const HIDDEN = new Set(['+7378742833', '+2562533', '+266696687', '+8566696', '+86282452253']);

/** `raw` as E.164, or null when it is no caller's number: absent, hidden, or not a phone number. */
export function callerNumberOf(raw: string | null | undefined): string | null {
  const parsed = raw ? parsePhoneNumberFromString(raw.trim()) : undefined;
  return parsed?.isPossible() && !HIDDEN.has(parsed.number) ? parsed.number : null;
}

/** What of `ends` is stored: the line is waited for here, after the call, never while somebody is on it. */
export async function storedEnds(ends: PhoneEnds | undefined): Promise<StoredEnds | undefined> {
  if (ends === undefined) return undefined;
  const line = await ends.line?.catch(() => undefined);
  return { from: ends.from, ...(line === undefined ? {} : { line }) };
}
