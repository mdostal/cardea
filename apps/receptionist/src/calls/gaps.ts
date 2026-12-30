// The stretches Cardea was out of a meeting that is one call (PANT-4247): its connection dropped, or the service
// stopped in the middle. Offsets from the call's start and a closed word only; nothing that was said.
import type { Store } from '../store/sqlite.js';

export type GapWhy = 'connection' | 'restart';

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

const minute = (ms: number): number => Math.floor(ms / 60_000) + 1;

/** The meeting service whose own transcript lines of this call are from; `whole`: every one of them. */
export interface LinesFrom {
  service: string;
  whole: boolean;
}

/** What the notes say of the gaps and of what fills them, in Cardea's own fixed words; empty when there are none. */
export function gapsText(gaps: readonly CallGap[], from?: LinesFrom): string {
  if (from?.whole === true)
    return `These notes are made from ${from.service}'s own transcript, not from what Cardea heard.`;
  const texts = gaps.map(({ fromMs, toMs }) => {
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
