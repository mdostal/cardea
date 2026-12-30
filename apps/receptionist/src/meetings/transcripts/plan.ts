// Says, before a meeting is joined, that its service's own transcript is looked for when it is over (PANT-4312,
// s45-after): only then is there a copy of the link, for the meeting's own is deleted at its end. The triggers of
// migration 0096 make it due, or stop it at an objection, in the write that stores what happened.
import type { SettingsDocument } from '../../settings/schema.js';
import type { Store } from '../../store/sqlite.js';
import { type JoinerKinds, transcriptChoices } from '../joiners.js';
import type { HandWay } from '../ways.js';

export async function planTranscript(
  db: Store,
  kinds: JoinerKinds,
  document: SettingsDocument,
  meeting: HandWay & { id: string },
  now: number,
): Promise<void> {
  if (meeting.link === undefined || transcriptChoices(document, kinds, meeting.platform).length === 0) return;
  await db.run(
    `insert into meeting_transcripts (meeting_id, link, state, updated_at)
       select ?, ?, 'planned', ? where not exists (select 1 from meeting_objections where meeting_id = ?)
       on conflict (meeting_id) do nothing`,
    [meeting.id, meeting.link, new Date(now).toISOString(), meeting.id],
  );
}
