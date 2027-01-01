// What the text session runner does to text (c4-channel-message-contract): inbound text is capped
// and stripped before the engine sees it, and a long reply is split at sentence ends.
import { INBOUND_TEXT_CAP, MAX_REPLY_PARTS } from './limits.js';

/** Control characters other than line feed and tab, and the bidirectional marks and overrides. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const STRIPPED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export interface CleanText {
  text: string;
  /** The message was longer than the cap and was cut. */
  cut: boolean;
}

/** Strips control and bidirectional override characters, then caps the text at `cap` characters. */
export function cleanInbound(raw: string, cap = INBOUND_TEXT_CAP): CleanText {
  const stripped = raw.replace(STRIPPED, '').replace(/\r\n?/g, '\n').trim();
  const chars = Array.from(stripped);
  if (chars.length <= cap) return { text: stripped, cut: false };
  return { text: chars.slice(0, cap).join(''), cut: true };
}

export interface SplitReply {
  parts: string[];
  /** Text was left over after the last part and was not sent. */
  cut: boolean;
}

/** The longest prefix of `text` within `max` characters that ends a sentence, a word, or else exactly at `max`. */
function head(text: string, max: number): string {
  const window = text.slice(0, max);
  let sentence = -1;
  for (const match of window.matchAll(/[.!?…]["')\]]?(?=\s|$)/g)) sentence = match.index + match[0].length;
  if (sentence > 0) return window.slice(0, sentence);
  const space = window.lastIndexOf(' ');
  if (space > 0) return window.slice(0, space);
  return window;
}

/** Splits a reply at sentence ends into at most `maxParts` messages of at most `max` characters each. */
export function splitReply(text: string, max: number, maxParts = MAX_REPLY_PARTS): SplitReply {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > 0 && parts.length < maxParts) {
    if (rest.length <= max) {
      parts.push(rest);
      rest = '';
      break;
    }
    const part = head(rest, max).trim();
    parts.push(part);
    rest = rest.slice(rest.indexOf(part) + part.length).trim();
  }
  return { parts, cut: rest.length > 0 };
}
