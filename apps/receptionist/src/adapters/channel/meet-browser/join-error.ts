// Turns an error thrown while joining Google Meet into what Cardea may keep of it: a reason of its own
// for the causes it knows, and for anything else the class and a cleaned message for one log line.
// Errors from Chrome and Playwright can carry the meeting link, addresses and page text; none of that
// leaves this file.
import type { JoinFailure } from '../../../contracts/meeting.js';
import { ProfileInUseError } from './attach.js';
import { ChromeMissingError } from './chrome.js';
import { NoDisplayError } from './display.js';

/** What a log line may say about an unknown join error. */
export interface JoinErrorInfo {
  readonly errorClass: string;
  readonly message: string;
}

const MAX_MESSAGE = 200;
const PLAYWRIGHT_CALL =
  /^(?:page|frame|locator|browser|browserType|browserContext|elementHandle|keyboard|mouse)\.[A-Za-z]+: /;

/** The reason a known cause gets, or `provider_error` for anything else. */
export function joinFailureOf(error: unknown): JoinFailure {
  if (error instanceof ChromeMissingError) return 'chrome_missing';
  if (error instanceof NoDisplayError) return 'no_display';
  if (error instanceof ProfileInUseError) return 'profile_in_use';
  return 'provider_error';
}

/** The class and a cleaned first line of the message: no link, address, meeting code or quoted text. */
export function describeJoinError(error: unknown): JoinErrorInfo {
  if (!(error instanceof Error)) return { errorClass: typeof error, message: '' };
  const name = error.name || error.constructor.name;
  const errorClass = /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : 'Error';
  return { errorClass, message: cleanMessage(error.message) };
}

function cleanMessage(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Playwright appends a call log and selectors on later lines; the first line says what went wrong.
  const first = (raw.split(/\r?\n/, 1)[0] ?? '').split(/\bCall log:/)[0] ?? '';
  // A Playwright message starts with the call that failed (`page.goto: `); that name is kept as it is.
  const call = PLAYWRIGHT_CALL.exec(first)?.[0] ?? '';
  const cleaned = first
    .slice(call.length)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, '<link>')
    .replace(/\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/gi, '<code>')
    .replace(/[^\s@<>]+@[^\s@<>]+/g, '<address>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<address>')
    .replace(/\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}\b/gi, '<address>')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, '<address>')
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '<text>')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are removed from the log.
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  const message = call + cleaned;
  return message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message;
}
