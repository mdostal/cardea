// The assistant one meeting's invitation names (PANT-3337, D108), in the receptionist's own file. The operator
// sets it; nothing in the invitation's text (title, organiser, description) is read for it, since that text is
// written by whoever sent the invitation. It is checked against the role's allowed list when stored
// (`checkAllowed`) and again when the meeting is joined.
import type { Store } from '../store/sqlite.js';

/** The assistant this meeting names, or undefined when the role's default answers. */
export async function readMeetingAssistant(store: Store, meetingId: string): Promise<string | undefined> {
  const row = await store.get<{ assistant: string }>('select assistant from meeting_assistants where meeting_id = ?', [
    meetingId,
  ]);
  return row?.assistant;
}

/** Names `assistant` for one stored meeting, or the role's default again when null. False: no such meeting. */
export async function writeMeetingAssistant(
  store: Store,
  meetingId: string,
  assistant: string | null,
  now = new Date().toISOString(),
): Promise<boolean> {
  const meeting = await store.get<{ id: string }>('select id from meetings where id = ?', [meetingId]);
  if (meeting === undefined) return false;
  if (assistant === null) {
    await store.run('delete from meeting_assistants where meeting_id = ?', [meetingId]);
    return true;
  }
  await store.run(
    `insert into meeting_assistants (meeting_id, assistant, set_at) values (?, ?, ?)
     on conflict (meeting_id) do update set assistant = excluded.assistant, set_at = excluded.set_at`,
    [meetingId, assistant, now],
  );
  return true;
}
