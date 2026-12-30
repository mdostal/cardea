// Lines of a call that Cardea did not hear itself (PANT-4312, migration 0097): they are stored after the call's own and
// belong where their time says. Everything that shows or reads a whole conversation puts them there.

import type { MeetingPlatform } from '../contracts/meeting.js';
import { serviceName } from '../meetings/platform-names.js';
import type { Store } from '../store/sqlite.js';

/** The channel of a call that holds nothing but a service's transcript: Cardea was in no conversation. */
export const TRANSCRIPT_CHANNEL = 'channel.transcript';

/** Where each kept line belongs. A line without a time stays with the one before it. */
export function placed<T extends { at_ms: number | null; source: string | null }>(rows: readonly T[]): T[] {
  if (rows.every(({ source }) => source === null)) return [...rows];
  let last = 0;
  return rows
    .map((row) => {
      const at = row.at_ms ?? last;
      // Only the call's own lines carry the time on: they are in order.
      if (row.source === null) last = at;
      return { row, at };
    })
    .sort((a, b) => a.at - b.at)
    .map(({ row }) => row);
}

/** What the notes of a call say about lines of it that a service wrote down; undefined when there are none. */
export async function sourceOf(
  db: Pick<Store, 'get'>,
  callId: string,
): Promise<{ platform: MeetingPlatform; service: string; whole: boolean } | undefined> {
  const row = await db.get<{ platform: MeetingPlatform | null; whole: number }>(
    `select m.platform, c.channel_id = ?2 as whole from calls c left join meetings m on m.id = c.meeting_id
       where c.id = ?1 and exists (select 1 from call_turns t where t.call_id = c.id and t.source is not null)`,
    [callId, TRANSCRIPT_CHANNEL],
  );
  if (row === undefined) return undefined;
  const platform = row.platform ?? 'unknown';
  return { platform, service: serviceName(platform), whole: Number(row.whole) === 1 };
}
