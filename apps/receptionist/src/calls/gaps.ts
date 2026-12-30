// The stretches Cardea was out of a meeting that is one call (PANT-4247): its connection dropped, or the service
// stopped in the middle. Or it was there and heard nobody (PANT-4301). Offsets from the call's start and a closed word only; nothing that was said.
import { machineTimeZone } from '../meetings/chat/time.js';
import type { Store } from '../store/sqlite.js';

export type GapWhy = 'connection' | 'restart' | 'not_heard';

/** A stretch in which nothing was heard, as times on the clock; no `until` when it was still so at the end. */
export interface Unheard {
  since: number;
  until?: number;
}

export interface CallGap {
  fromMs: number;
  /** Null when it did not get back in: everything from `fromMs` on is missing. */
  toMs: number | null;
  why: GapWhy;
}

export async function listGaps(db: Pick<Store, 'all'>, callId: string): Promise<CallGap[]> {
  const rows = await db.all<{ from_ms: number; to_ms: number | null; why: GapWhy }>(
    'select from_ms, to_ms, why from call_gaps where call_id = ? order by idx',
    [callId],
  );
  return rows.map((row) => ({ fromMs: row.from_ms, toMs: row.to_ms, why: row.why }));
}

/** Opens a gap at `fromMs`; it stays open until the call goes on. */
export async function openGap(tx: Store, callId: string, fromMs: number, why: GapWhy): Promise<void> {
  await tx.run(
    `insert into call_gaps (call_id, idx, from_ms, why)
       select ?, coalesce(max(idx), -1) + 1, ?, ? from call_gaps where call_id = ?`,
    [callId, Math.max(0, Math.round(fromMs)), why, callId],
  );
}

/** It is in the meeting again: whatever was open ends here. */
export async function closeGaps(tx: Store, callId: string, toMs: number): Promise<void> {
  await tx.run('update call_gaps set to_ms = max(from_ms, ?) where call_id = ? and to_ms is null', [
    Math.max(0, Math.round(toMs)),
    callId,
  ]);
}

/** It heard nobody when it left: that stretch goes on until it is back. */
export const stillUnheard = (all: readonly Unheard[]): boolean => all.length > 0 && all.at(-1)?.until === undefined;

/** Two stretches this near each other are one: it left and came back, and still heard nobody. */
const UNHEARD_NEAR_MS = 90_000;

/** Writes the stretches in which nothing was heard; one without an end stays open, as a dropped connection does. */
export async function writeUnheard(tx: Store, callId: string, startedAt: number, all: readonly Unheard[]) {
  for (const { since, until } of all) {
    const from = Math.max(0, Math.round(since - startedAt));
    const to = until === undefined ? null : Math.max(from, Math.round(until - startedAt));
    const last = await tx.get<{ idx: number; to_ms: number | null; why: GapWhy }>(
      'select idx, to_ms, why from call_gaps where call_id = ? order by idx desc limit 1',
      [callId],
    );
    if (last?.why === 'not_heard' && last.to_ms !== null && from - last.to_ms <= UNHEARD_NEAR_MS) {
      await tx.run('update call_gaps set to_ms = ? where call_id = ? and idx = ?', [
        to === null ? null : Math.max(to, last.to_ms),
        callId,
        last.idx,
      ]);
      continue;
    }
    await openGap(tx, callId, from, 'not_heard');
    if (to !== null) await closeGaps(tx, callId, to);
  }
}

const minute = (ms: number): number => Math.floor(ms / 60_000) + 1;

/** "10:04" of an offset from the call's start, 24-hour, on this computer's clock unless told otherwise. */
export function gapClock(startedAt: string, timeZone = machineTimeZone()): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return (ms) => format.format(new Date(Date.parse(startedAt) + ms));
}

/** The meeting service whose own transcript lines of this call are from; `whole`: every one of them. */
export interface LinesFrom {
  service: string;
  whole: boolean;
}

/** What the notes say of the gaps and of what fills them, in Cardea's own fixed words; empty when there are none. */
export function gapsText(gaps: readonly CallGap[], at: (ms: number) => string, from?: LinesFrom): string {
  if (from?.whole === true)
    return `These notes are made from ${from.service}'s own transcript, not from what Cardea heard.`;
  const texts = gaps.map(({ fromMs, toMs, why }) => {
    if (why === 'not_heard') return `Nothing heard from ${at(fromMs)} to ${toMs === null ? 'the end' : at(toMs)}.`;
    const start = minute(fromMs);
    if (toMs === null)
      return `Cardea dropped out in minute ${start} and did not get back in.${from ? '' : ' Anything said later is missing.'}`;
    const to = minute(toMs);
    const when = start === to ? `in minute ${start}` : `from minute ${start} to minute ${to}`;
    return `Cardea was out of the meeting ${when}.${from ? '' : ' What was said then is missing.'}`;
  });
  if (from !== undefined) texts.push(`What was said then is from ${from.service}'s own transcript.`);
  return texts.join(' ');
}
