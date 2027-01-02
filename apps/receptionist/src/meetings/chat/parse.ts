// Reading a saved meeting chat (PANT-2758): the text Google Meet, Zoom and Microsoft Teams give when a
// person copies the chat panel or saves the chat. It finds who wrote each message and when, joins the
// lines of one message, and leaves out what the platform itself wrote ("Alex joined"). Nothing here
// acts on what a message says: every message is data (D42), and none of it is logged.
//
// The layouts understood, by the line that starts a message:
//
// - `panel_copy`: a name on its own line, then a time on its own line ("10:02 AM"), then the message.
//   This is what copying the chat panel of Meet, Zoom or Teams gives.
// - `teams_copy`: "[10:02 AM] Alex Rivera" (the bracket may hold a date too), then the message.
// - `zoom_saved`: "10:02:15 From Alex Rivera to Everyone:" then the message on lines that start with a
//   tab; older Zoom versions wrote "10:02:15 From Alex Rivera : the message" on one line.
// - `zoom_recording`: "00:12:34<tab>Alex Rivera:<tab>the message", time from the start of the recording.
// - `meet_recording`: "00:12:34.567,00:12:34.567" then "Alex Rivera : the message", time from the start
//   of the recording, as Meet saves the chat beside a recording.
import type { MeetingPlatform } from '../../contracts/meeting.js';
import { withoutByteOrderMark } from '../../text/hidden.js';

export const CHAT_FORMATS = ['auto', 'meet', 'zoom', 'teams'] as const;
export type ChatFormat = (typeof CHAT_FORMATS)[number];

export const CHAT_LAYOUTS = ['panel_copy', 'teams_copy', 'zoom_saved', 'zoom_recording', 'meet_recording'] as const;
export type ChatLayout = (typeof CHAT_LAYOUTS)[number];

/** A clock time of the meeting's day, or a time from the start of its recording; in seconds. */
export type ChatTime = { kind: 'clock'; seconds: number } | { kind: 'offset'; seconds: number };

export interface ParsedChatMessage {
  author: string;
  time: ChatTime;
  text: string;
  /** The line it starts on, counted from 1. */
  line: number;
}

export interface ParsedChat {
  layout: ChatLayout;
  /** The platform the layout belongs to; `unknown` for a copied panel when the format was not named. */
  platform: MeetingPlatform;
  messages: ParsedChatMessage[];
  /** Lines the platform wrote, left out. */
  systemLines: number;
  /** Lines that belong to no message: before the first one, or not understood. */
  unreadLines: number;
}

export type ParseChatResult = { ok: true; chat: ParsedChat } | { ok: false; reason: string };

const LAYOUTS_OF: Readonly<Record<ChatFormat, readonly ChatLayout[]>> = {
  auto: CHAT_LAYOUTS,
  meet: ['meet_recording', 'panel_copy'],
  zoom: ['zoom_saved', 'zoom_recording', 'panel_copy'],
  teams: ['teams_copy', 'panel_copy'],
};

const PLATFORM_OF: Readonly<Record<Exclude<ChatLayout, 'panel_copy'>, MeetingPlatform>> = {
  teams_copy: 'teams',
  zoom_saved: 'zoom',
  zoom_recording: 'zoom',
  meet_recording: 'google_meet',
};

const PLATFORM_OF_FORMAT: Readonly<Record<ChatFormat, MeetingPlatform>> = {
  auto: 'unknown',
  meet: 'google_meet',
  zoom: 'zoom',
  teams: 'teams',
};

export const NOT_A_CHAT =
  'No chat messages were found. Paste or save the chat as Google Meet, Zoom or Microsoft Teams give it: a name, then a time, then the message.';

// "10:02", "10:02:15", "10:02 AM", "10:02 p.m."
const CLOCK = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s?([AaPp])\.?\s?[Mm]\.?)?`;
const TIME_LINE = new RegExp(String.raw`^\s*${CLOCK}\s*$`);
const ENDS_IN_CLOCK = new RegExp(`${CLOCK}$`);
const TEAMS_HEADER = /^\[([^\]]{1,40})\]\s+(\S.{0,199})$/;
const ZOOM_SAVED = /^(\d{1,2}):(\d{2}):(\d{2})\s+From\s+([^:]+?)\s+to\s+([^:]+?):\s*(.*)$/;
const ZOOM_SAVED_OLD = /^(\d{1,2}):(\d{2}):(\d{2})\s+From\s+([^:]+?)\s+:\s?(.*)$/;
const ZOOM_RECORDING = /^(\d{1,2}):(\d{2}):(\d{2})\t([^\t]{1,200}?):\t?(.*)$/;
const MEET_CUE = /^\s*(\d{1,2}):(\d{2}):(\d{2})[.,]\d{1,3}\s*,\s*\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}\s*$/;
const MEET_CUE_LINE = /^(.{1,200}?)\s?:\s(.*)$/;

/** A name as a platform writes it into its own lines: capitalised words, at most five. */
const NAME = String.raw`[\p{Lu}][\p{L}\p{M}'’.-]*(?: [\p{Lu}][\p{L}\p{M}'’.-]*){0,4}(?: \([\p{L} ]{1,20}\))?`;

/** Lines a platform writes into the chat itself; a person's words are never matched by one of these. */
const SYSTEM_LINES: readonly RegExp[] = [
  new RegExp(String.raw`^${NAME} (?:has )?(?:joined|left)(?: the (?:meeting|call|chat|conversation))?\.?$`, 'u'),
  new RegExp(String.raw`^${NAME} (?:started|stopped) (?:recording|transcription|the recording)\.?$`, 'u'),
  new RegExp(String.raw`^${NAME} added ${NAME} to the (?:meeting|chat)\.?$`, 'u'),
  new RegExp(String.raw`^${NAME} removed ${NAME} from the (?:meeting|chat)\.?$`, 'u'),
  /^(?:the )?meeting (?:has )?(?:started|ended)(?::.*|\.)?$/i,
  /^(?:recording|transcription|live captions) (?:has )?(?:started|stopped|ended)\.?$/i,
  /^messages (?:can only be seen by people in the call|won['’]t be saved|will be deleted|are deleted)\b.*$/i,
  /^continuous chat is (?:on|off)\b.*$/i,
  /^reacted to ".*" with \S+$/i,
  /^removed a \S+ reaction from ".*"$/i,
];

export const isSystemLine = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed !== '' && SYSTEM_LINES.some((pattern) => pattern.test(trimmed));
};

function clockSeconds(hours: string, minutes: string, seconds: string | undefined, half: string | undefined) {
  let hour = Number(hours);
  const minute = Number(minutes);
  const second = seconds === undefined ? 0 : Number(seconds);
  if (minute > 59 || second > 59) return undefined;
  if (half !== undefined) {
    if (hour < 1 || hour > 12) return undefined;
    const pm = half.toLowerCase() === 'p';
    hour = (hour % 12) + (pm ? 12 : 0);
  } else if (hour > 23) return undefined;
  return hour * 3600 + minute * 60 + second;
}

const timeOf = (match: RegExpMatchArray | null, from = 1): number | undefined =>
  match === null
    ? undefined
    : clockSeconds(match[from] ?? '', match[from + 1] ?? '', match[from + 2], match[from + 3] ?? undefined);

const offsetOf = (h: string | undefined, m: string | undefined, s: string | undefined): number | undefined => {
  const [hours, minutes, seconds] = [Number(h), Number(m), Number(s)];
  return minutes > 59 || seconds > 59 ? undefined : hours * 3600 + minutes * 60 + seconds;
};

/** A line that starts a message: who, when, and any words on the same line. */
interface Header {
  author: string;
  time: ChatTime;
  first?: string;
  /** How many lines the header takes. */
  span: number;
}

type ReadHeader = (lines: readonly string[], at: number) => Header | undefined;

const readers: Readonly<Record<ChatLayout, ReadHeader>> = {
  panel_copy(lines, at) {
    const name = lines[at]?.trim() ?? '';
    const next = lines[at + 1] ?? '';
    if (name === '' || name.length > 100 || TIME_LINE.test(name)) return undefined;
    const seconds = timeOf(next.match(TIME_LINE));
    return seconds === undefined ? undefined : { author: name, time: { kind: 'clock', seconds }, span: 2 };
  },
  teams_copy(lines, at) {
    const match = (lines[at] ?? '').trim().match(TEAMS_HEADER);
    if (match === null) return undefined;
    const seconds = timeOf((match[1] ?? '').trim().match(ENDS_IN_CLOCK));
    const author = (match[2] ?? '').trim();
    return seconds === undefined || author === '' ? undefined : { author, time: { kind: 'clock', seconds }, span: 1 };
  },
  zoom_saved(lines, at) {
    const line = lines[at] ?? '';
    const now = line.match(ZOOM_SAVED);
    const old = now === null ? line.match(ZOOM_SAVED_OLD) : null;
    const match = now ?? old;
    if (match === null) return undefined;
    const seconds = clockSeconds(match[1] ?? '', match[2] ?? '', match[3], undefined);
    const author = (match[4] ?? '').trim();
    if (seconds === undefined || author === '') return undefined;
    const first = (now === null ? match[5] : match[6]) ?? '';
    return { author, time: { kind: 'clock', seconds }, span: 1, ...(first.trim() === '' ? {} : { first }) };
  },
  zoom_recording(lines, at) {
    const match = (lines[at] ?? '').match(ZOOM_RECORDING);
    if (match === null) return undefined;
    const seconds = offsetOf(match[1], match[2], match[3]);
    const author = (match[4] ?? '').trim();
    if (seconds === undefined || author === '') return undefined;
    const first = match[5] ?? '';
    return { author, time: { kind: 'offset', seconds }, span: 1, ...(first.trim() === '' ? {} : { first }) };
  },
  meet_recording(lines, at) {
    const cue = (lines[at] ?? '').match(MEET_CUE);
    if (cue === null) return undefined;
    const seconds = offsetOf(cue[1], cue[2], cue[3]);
    const said = (lines[at + 1] ?? '').match(MEET_CUE_LINE);
    const author = (said?.[1] ?? '').trim();
    if (seconds === undefined || said === null || author === '') return undefined;
    return { author, time: { kind: 'offset', seconds }, span: 2, first: said[2] ?? '' };
  },
};

function headerCount(lines: readonly string[], layout: ChatLayout): number {
  let count = 0;
  for (let at = 0; at < lines.length; at++) if (readers[layout](lines, at) !== undefined) count++;
  return count;
}

/** The layout most lines of `lines` start a message in, among those `format` allows. */
function layoutOf(lines: readonly string[], format: ChatFormat): ChatLayout | undefined {
  let best: { layout: ChatLayout; count: number } | undefined;
  for (const layout of LAYOUTS_OF[format]) {
    const count = headerCount(lines, layout);
    // The copied panel comes last: a more particular layout wins a tie.
    if (count > 0 && (best === undefined || count > best.count)) best = { layout, count };
  }
  return best?.layout;
}

/** The body of one message: system lines out, a leading tab off, blank lines at its ends dropped. */
function body(lines: readonly string[], layout: ChatLayout): { text: string; system: number } {
  let system = 0;
  const kept: string[] = [];
  for (const raw of lines) {
    const line = (layout === 'zoom_saved' ? raw.replace(/^\t/, '') : raw).replace(/\s+$/, '');
    if (isSystemLine(line)) system++;
    else kept.push(line);
  }
  const text = kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, system };
}

/** Reads a saved chat. Fails with a sentence for the operator when no message is found. */
export function parseChat(raw: string, format: ChatFormat = 'auto'): ParseChatResult {
  const lines = withoutByteOrderMark(raw).split(/\r\n|\r|\n/);
  const layout = layoutOf(lines, format);
  if (layout === undefined) return { ok: false, reason: NOT_A_CHAT };
  const read = readers[layout];

  const messages: ParsedChatMessage[] = [];
  let systemLines = 0;
  let unreadLines = 0;
  let current: { header: Header; line: number; lines: string[] } | undefined;
  const close = () => {
    if (current === undefined) return;
    const { header, line } = current;
    const { text, system } = body([...(header.first === undefined ? [] : [header.first]), ...current.lines], layout);
    systemLines += system;
    if (text !== '') messages.push({ author: header.author, time: header.time, text, line });
    current = undefined;
  };

  for (let at = 0; at < lines.length; ) {
    const header = read(lines, at);
    if (header !== undefined) {
      close();
      current = { header, line: at + 1, lines: [] };
      at += header.span;
      continue;
    }
    const line = lines[at] ?? '';
    if (current !== undefined) current.lines.push(line);
    else if (isSystemLine(line)) systemLines++;
    else if (line.trim() !== '') unreadLines++;
    at++;
  }
  close();
  if (messages.length === 0) return { ok: false, reason: NOT_A_CHAT };
  const platform = layout === 'panel_copy' ? PLATFORM_OF_FORMAT[format] : PLATFORM_OF[layout];
  return { ok: true, chat: { layout, platform, messages, systemLines, unreadLines } };
}
