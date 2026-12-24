// One meeting's override of the role's research settings (PANT-3342), in the receptionist's own file. The operator
// sets it with `meetings.research`; nothing in the invitation's text or said in the meeting changes it.
import type { ResearchDepth, ResearchInCalls, ResearchOverride } from '../settings/research.js';
import type { Store } from '../store/sqlite.js';

interface Row {
  in_calls: ResearchInCalls | null;
  depth: ResearchDepth | null;
  drive: number | null;
}

/** The override this meeting holds, or undefined when the role's settings answer. */
export async function readMeetingResearch(store: Store, meetingId: string): Promise<ResearchOverride | undefined> {
  const row = await store.get<Row>('select in_calls, depth, drive from meeting_research where meeting_id = ?', [
    meetingId,
  ]);
  if (row === undefined) return undefined;
  return {
    ...(row.in_calls === null ? {} : { in_calls: row.in_calls }),
    ...(row.depth === null ? {} : { depth: row.depth }),
    ...(row.drive === null ? {} : { drive: row.drive === 1 }),
  };
}

/**
 * Sets the fields of `override` for one stored meeting, keeping the others it held; null clears the override so the
 * role's settings answer again. False: no such meeting.
 */
export async function writeMeetingResearch(
  store: Store,
  meetingId: string,
  override: ResearchOverride | null,
  now = new Date().toISOString(),
): Promise<boolean> {
  const meeting = await store.get<{ id: string }>('select id from meetings where id = ?', [meetingId]);
  if (meeting === undefined) return false;
  if (override === null) {
    await store.run('delete from meeting_research where meeting_id = ?', [meetingId]);
    return true;
  }
  const merged = { ...(await readMeetingResearch(store, meetingId)), ...override };
  await store.run(
    `insert into meeting_research (meeting_id, in_calls, depth, drive, set_at) values (?, ?, ?, ?, ?)
     on conflict (meeting_id) do update set in_calls = excluded.in_calls, depth = excluded.depth,
       drive = excluded.drive, set_at = excluded.set_at`,
    [
      meetingId,
      merged.in_calls ?? null,
      merged.depth ?? null,
      merged.drive === undefined ? null : merged.drive ? 1 : 0,
      now,
    ],
  );
  return true;
}
