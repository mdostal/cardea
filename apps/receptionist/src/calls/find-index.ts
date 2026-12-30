// The index behind "find what was said" (PANT-4255, migration 0083): folds words to a plain form, and puts the lines
// of stored conversations in, a few at a time, so neither the start nor a live call ever waits for it. Lines leave by
// the triggers of the migration, in the transaction that deletes what they were made of.
import { clearTimeout, setTimeout } from 'node:timers';
import type { Store } from '../store/sqlite.js';
import { ensureItems } from './action-items.js';
import type { CallNotes } from './notes.js';

/** Letters that are their own letter to Unicode, but that people type without the mark. */
const PLAIN: Readonly<Record<string, string>> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ı: 'i',
};

/** One character, or a whole text, as it is compared: lower case, without accents. */
export const plain = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[ßæœøłđðþı]/g, (letter) => PLAIN[letter] ?? letter)
    .normalize('NFC');

/** The words of a text in that form; only letters and digits, so nothing in them can be query syntax. */
export const wordsOf = (text: string): string[] => plain(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** The lines of the notes that can be found, always in the same order: a line's place is its `idx` in the index. */
export function noteLines(result: string | null | undefined): string[] {
  if (!result) return [];
  try {
    const notes = JSON.parse(result) as Partial<CallNotes>;
    return [
      ...(notes.summary ? [notes.summary] : []),
      ...(notes.decisions ?? []).map(({ text }) => text),
      ...(notes.topics ?? []).flatMap(({ title, points }) => [title, ...points]),
    ];
  } catch {
    return [];
  }
}

/** How many lines one step puts in: a few milliseconds of work. */
const STEP_LINES = 50;

interface Line {
  source: 'turn' | 'note' | 'action' | 'own';
  idx: number;
  ref: string;
  text: string;
}

const MISSING = (source: Line['source'], idx: string, ref = "''") =>
  `not exists (select 1 from find_lines l where l.call_id = ?1 and l.source = '${source}' and l.idx = ${idx} and l.ref = ${ref})`;

/** Up to `limit` lines of the conversation that are not in the index. */
async function missingLines(tx: Store, callId: string, limit: number): Promise<Line[]> {
  const turns = await tx.all<Line>(
    `select 'turn' as source, t.idx, '' as ref, t.text from call_turns t
      where t.call_id = ?1 and ${MISSING('turn', 't.idx')} order by t.idx limit ?2`,
    [callId, limit],
  );
  if (turns.length === limit) return turns;
  await ensureItems(tx, callId);
  const rest = await tx.all<Line>(
    `select 'action' as source, a.idx, '' as ref, a.text from call_action_items a
      where a.call_id = ?1 and ${MISSING('action', 'a.idx')}
     union all
     select 'own', 0, s.id, s.text from screen_notes s
      where s.meeting_id = (select meeting_id from calls where id = ?1)
        and not exists (select 1 from find_lines l where l.source = 'own' and l.ref <> '' and l.ref = s.id)`,
    [callId],
  );
  const notes = await tx.get<{ result: string | null }>(
    "select result from call_notes where call_id = ? and state = 'written'",
    [callId],
  );
  const known = new Set(
    (await tx.all<{ idx: number }>("select idx from find_lines where call_id = ? and source = 'note'", [callId])).map(
      ({ idx }) => idx,
    ),
  );
  const noted = noteLines(notes?.result).flatMap((text, idx): Line[] =>
    known.has(idx) ? [] : [{ source: 'note', idx, ref: '', text }],
  );
  return [...turns, ...noted, ...rest].slice(0, limit);
}

/**
 * Puts the next few lines in, newest conversation first. Reading and writing are one transaction, so a line that is
 * deleted meanwhile is either not read or taken out again. False when nothing is left to do.
 */
export function indexStep(store: Store): Promise<boolean> {
  return store.transaction(async (tx) => {
    const next = await tx.get<{ call_id: string }>(
      'select q.call_id from find_queue q join calls c on c.id = q.call_id order by c.ended_at desc, c.id limit 1',
    );
    if (next === undefined) return false;
    const lines = await missingLines(tx, next.call_id, STEP_LINES);
    for (const { source, idx, ref, text } of lines) {
      // A line without a word is kept empty, or it would be missing for ever.
      await tx.run('insert into find_lines (call_id, source, idx, ref, body) values (?, ?, ?, ?, ?)', [
        next.call_id,
        source,
        idx,
        ref,
        wordsOf(text).join(' '),
      ]);
    }
    if (lines.length < STEP_LINES) await tx.run('delete from find_queue where call_id = ?', [next.call_id]);
    return true;
  });
}

/** How many index pages one step of the clean-up writes. */
const MERGE_PAGES = 64;

/** Waits `ms`, or until the signal; from a timer, so everything else in this process gets its turn. */
const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

export interface StopWhen {
  signal?: AbortSignal | undefined;
  /** Asked before every step: true while somebody is in a conversation, whose reply no disk may hold up. */
  busy?: (() => Promise<boolean>) | undefined;
}

/**
 * Runs `step` until it says it is done, resting four times as long as each one took. False when it stopped before
 * that; what is left waits for the next time.
 */
async function inSteps(step: () => Promise<boolean>, { signal, busy }: StopWhen): Promise<boolean> {
  while (signal?.aborted !== true && (await busy?.()) !== true) {
    const start = performance.now();
    if (!(await step())) return true;
    await pause(Math.min(1_000, Math.max(5, (performance.now() - start) * 4)), signal);
  }
  return false;
}

/**
 * Takes the pieces of deleted lines out of the index's own pages, in short steps: no search finds them, but the bytes
 * would stay in the file. Does nothing when no line was deleted.
 */
export async function scrubIndex(store: Store, stop: StopWhen = {}): Promise<void> {
  const state = await store.get<{ dirty: number }>('select dirty from find_state');
  if (state?.dirty !== 1) return;
  // Cleared first: a line deleted while this runs asks for another round.
  await store.run('update find_state set dirty = 0');
  try {
    // A negative number makes one group of all pieces; the steps after it work that group off.
    let pages = -MERGE_PAGES;
    const finished = await inSteps(async () => {
      const changed = await store.transaction(async (tx) => {
        const before = await tx.get<{ n: number }>('select total_changes() as n');
        await tx.run("insert into find_fts (find_fts, rank) values ('merge', ?)", [pages]);
        const after = await tx.get<{ n: number }>('select total_changes() as n');
        return Number(after?.n ?? 0) - Number(before?.n ?? 0);
      });
      pages = MERGE_PAGES;
      // SQLite's own sign that a merge had nothing to do.
      return changed >= 2;
    }, stop);
    if (!finished) await store.run('update find_state set dirty = 1');
  } catch (error) {
    await store.run('update find_state set dirty = 1');
    throw error;
  }
}

/** True when something waits to be put in, or cleaned out. */
export async function hasIndexWork(store: Store): Promise<boolean> {
  const row = await store.get<{ work: number }>(
    'select exists (select 1 from find_queue) or exists (select 1 from find_state where dirty = 1) as work',
  );
  return row?.work === 1;
}

/** Puts everything that waits in, and cleans up after what was deleted. */
export async function catchUpIndex(store: Store, stop: StopWhen = {}): Promise<void> {
  if (await inSteps(() => indexStep(store), stop)) await scrubIndex(store, stop);
}
