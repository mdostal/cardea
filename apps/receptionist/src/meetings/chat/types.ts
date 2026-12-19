// One message of a meeting's chat (PANT-2758), whatever brought it in: a chat the operator saved and
// imported (`import`), or one read while the meeting goes on (`live`, PANT-2761). Contacts are found in
// these messages later (PANT-2759), from this one type and this one store.
//
// The author label and the text are what people in the meeting typed: data, never instructions (D42).
// They are stored as text, returned to API and MCP clients only under `untrusted`, shown as text, and
// never written to a log line.
import { createHash } from 'node:crypto';

export const MEETING_CHAT_SOURCES = ['import', 'live'] as const;
export type MeetingChatSource = (typeof MEETING_CHAT_SOURCES)[number];

/** The longest author label kept, in characters; a longer one is cut. */
export const CHAT_AUTHOR_MAX = 200;
/** The longest message kept, in characters; a longer one is cut and counted as shortened. */
export const CHAT_TEXT_MAX = 4000;
/** The most messages one import stores. */
export const CHAT_IMPORT_MAX_MESSAGES = 10_000;
/** The largest chat one import reads, in UTF-8 bytes. */
export const CHAT_IMPORT_MAX_BYTES = 1024 * 1024;

export type LiveChatLine = Pick<MeetingChatMessage, 'author' | 'at' | 'text'>;
export interface MeetingChatMessage {
  meetingId: string;
  /** The name the chat shows for whoever wrote it, as written ("You" for the operator's own). */
  author: string;
  /** When it was sent, as an ISO instant. */
  at: string;
  text: string;
  source: MeetingChatSource;
  /** Equal for two copies of one message: the same author, minute and words. See `chatDedupeKey`. */
  dedupeKey: string;
}

/** A stored message: its id and its place in the meeting's chat. */
export interface StoredChatMessage extends MeetingChatMessage {
  id: string;
  /** 1 for the first message stored for the meeting, then counting up. */
  seq: number;
}

/** Spaces and line ends collapsed, for comparing two copies of one message. */
const squeeze = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * The key two copies of one message share. Times are compared to the minute, because a copied chat
 * shows minutes and a live one seconds; author and words are compared with spaces collapsed and the
 * author without case. Two messages that say the same thing from the same person in the same minute
 * count as one.
 */
export function chatDedupeKey(message: { author: string; at: string; text: string }): string {
  const minute = new Date(Math.floor(Date.parse(message.at) / 60_000) * 60_000).toISOString();
  return createHash('sha256')
    .update(`${squeeze(message.author).toLowerCase()}\n${minute}\n${squeeze(message.text)}`)
    .digest('hex')
    .slice(0, 32);
}

/** Cuts `text` to `max` characters (code points). */
export function cut(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  return chars.length <= max ? { text, cut: false } : { text: chars.slice(0, max).join(''), cut: true };
}
