// Finds what was said and noted in one receptionist's own file (PANT-4255): the lines that hold every word typed, in
// any order, also as a part of a word and without its accents. The full-text index narrows by three-letter pieces and
// the line itself decides, so a word shorter than that, or a SQLite without the index, only makes it slower. What was
// typed is cut to letters and digits first and always bound, so it can never be query syntax. The words that come back
// are read from where they are stored: outside data.
import { hasSqliteFts5, type Store } from '../store/sqlite.js';
import { CALLER_NAME } from './call-row.js';
import {
  type ConversationFilter,
  type ConversationKind,
  type ConversationType,
  KIND_TEST,
  TYPE,
  within,
} from './conversations.js';
import { noteLines, plain, wordsOf } from './find-index.js';

/** Where a line was found: said in the conversation, in the notes, an action item, or the operator's own note. */
export const SAID_KINDS = ['said', 'note', 'action', 'own_note'] as const;
export type SaidKind = (typeof SAID_KINDS)[number];

export interface SaidPlace {
  at: string;
  /** As in the list of conversations; within the conversation itself, the lines after `line`. */
  same: 'all' | 'none' | { call: string; line: number };
}

export interface SaidQuery extends Omit<ConversationFilter, 'search'> {
  words: string;
  kinds: readonly ConversationKind[];
  limit: number;
  after?: SaidPlace | undefined;
}

export interface SaidLine {
  /** Its place in the index, for the next page only. */
  place: number;
  callId: string;
  type: ConversationType;
  startedAt: string;
  endedAt: string;
  meetingId: string | null;
  meetingTitle: string | null;
  callerName: string | null;
  kind: SaidKind;
  /** The transcript line, and when it was said, in ms from the start; null for notes, and where no time was kept. */
  turn: number | null;
  atMs: number | null;
  role: 'party' | 'assistant' | 'operator' | null;
  speaker: string | null;
  text: string;
}

export interface SaidPage {
  lines: SaidLine[];
  /** All lines found, and in how many conversations, over all pages. */
  found: number;
  conversations: number;
  /** Conversations whose words are not all in the index yet. */
  waiting: number;
}

/** The most words of one search that count, and the most pieces the index is asked for. */
const MAX_WORDS = 12;
const MAX_PIECES = 24;

/** The three-letter pieces of the words as an index query; undefined when every word is shorter. */
function piecesOf(words: readonly string[]): string | undefined {
  const pieces = new Set<string>();
  for (const word of words) {
    const letters = [...word];
    for (let i = 0; i + 3 <= letters.length; i++) pieces.add(letters.slice(i, i + 3).join(''));
  }
  return pieces.size === 0
    ? undefined
    : [...pieces]
        .slice(0, MAX_PIECES)
        .map((piece) => `"${piece}"`)
        .join(' AND ');
}

const KIND_OF: Readonly<Record<string, SaidKind>> = { turn: 'said', note: 'note', action: 'action', own: 'own_note' };

/** Whether this SQLite has the index at all; asked once. */
let indexed: boolean | undefined;
function indexThere(): boolean {
  indexed ??= hasSqliteFts5();
  return indexed;
}

export async function findSaid(
  store: Store,
  query: SaidQuery,
  // A test asks without the index.
  hasIndex: boolean = indexThere(),
): Promise<SaidPage> {
  const queue = await store.get<{ n: number }>('select count(*) as n from find_queue');
  const nothing = { lines: [], found: 0, conversations: 0, waiting: Number(queue?.n ?? 0) };
  const words = [...new Set(wordsOf(query.words))].slice(0, MAX_WORDS);
  if (words.length === 0) return nothing;
  const filter = within(query);
  const pieces = hasIndex ? piecesOf(words) : undefined;
  const from = `find_lines l join calls c on c.id = l.call_id`;
  const tests = [
    ...(pieces === undefined ? [] : ['l.id in (select rowid from find_fts where find_fts match ?)']),
    ...words.map(() => 'instr(l.body, ?) > 0'),
    filter.sql,
    `(${query.kinds.map((kind) => KIND_TEST[kind]).join(' or ')})`,
  ].join(' and ');
  const values = [...(pieces === undefined ? [] : [pieces]), ...words, ...filter.values];
  const total = await store.get<{ n: number; calls: number }>(
    `select count(*) as n, count(distinct l.call_id) as calls from ${from} where ${tests}`,
    values,
  );
  const { after } = query;
  const place =
    after === undefined
      ? { sql: '1', values: [] }
      : after.same === 'all'
        ? { sql: 'c.ended_at <= ?', values: [after.at] }
        : after.same === 'none'
          ? { sql: 'c.ended_at < ?', values: [after.at] }
          : {
              sql: '(c.ended_at < ? or (c.ended_at = ? and (c.id < ? or (c.id = ? and l.id > ?))))',
              values: [after.at, after.at, after.same.call, after.same.call, after.same.line],
            };
  const rows = await store.all<{
    place: number;
    call_id: string;
    type: ConversationType;
    started_at: string;
    ended_at: string;
    meeting_id: string | null;
    title: string | null;
    caller_name: string | null;
    source: string;
    idx: number;
    role: SaidLine['role'];
    speaker: string | null;
    at_ms: number | null;
    text: string | null;
    result: string | null;
  }>(
    `select l.id as place, c.id as call_id, ${TYPE} as type, c.started_at, c.ended_at, c.meeting_id,
         (select title from meetings where id = c.meeting_id) as title, ${CALLER_NAME} as caller_name,
         l.source, l.idx, t.role, t.speaker, t.at_ms,
         case l.source when 'turn' then t.text
           when 'action' then (select text from call_action_items a where a.call_id = c.id and a.idx = l.idx)
           when 'own' then (select text from screen_notes s where s.id = l.ref) end as text,
         case l.source when 'note' then (select result from call_notes n where n.call_id = c.id) end as result
       from ${from} left join call_turns t on l.source = 'turn' and t.call_id = l.call_id and t.idx = l.idx
      where ${tests} and ${place.sql} order by c.ended_at desc, c.id desc, l.id limit ?`,
    [...values, ...place.values, query.limit],
  );
  return {
    ...nothing,
    found: Number(total?.n ?? 0),
    conversations: Number(total?.calls ?? 0),
    lines: rows.map((row) => ({
      place: row.place,
      callId: row.call_id,
      type: row.type,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      meetingId: row.meeting_id,
      meetingTitle: row.title,
      callerName: row.caller_name,
      kind: KIND_OF[row.source] ?? 'note',
      turn: row.source === 'turn' ? row.idx : null,
      atMs: row.at_ms,
      role: row.role,
      speaker: row.speaker,
      text: around(row.text ?? noteLines(row.result)[row.idx] ?? '', words),
    })),
  };
}

/** The most of a line that is shown. */
export const SAID_CHARS = 300;

/** The line, or of a long one the part around the first word found. */
export function around(text: string, words: readonly string[]): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= SAID_CHARS) return clean;
  // Where each letter of the plain form came from: an accent or a ligature changes the length.
  let folded = '';
  const from: number[] = [];
  let place = 0;
  for (const letter of clean) {
    const small = plain(letter);
    for (let i = 0; i < small.length; i++) from.push(place);
    folded += small;
    place += letter.length;
  }
  const first = Math.min(...words.map((word) => folded.indexOf(word)).filter((found) => found >= 0));
  const hit = Number.isFinite(first) ? (from[first] ?? 0) : 0;
  const room = SAID_CHARS - 2;
  let start = Math.max(0, Math.min(hit - Math.floor(room / 3), clean.length - room));
  // From the start of a word, when one is near.
  const space = start === 0 ? -1 : clean.indexOf(' ', start);
  if (space >= 0 && space < hit && space - start < 40) start = space + 1;
  const part = Array.from(clean.slice(start, start + room))
    .join('')
    .trim();
  return `${start > 0 ? '…' : ''}${part}${start + room < clean.length ? '…' : ''}`;
}
