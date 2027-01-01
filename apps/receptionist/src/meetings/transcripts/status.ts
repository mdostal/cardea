// What the operator reads of a meeting's transcript at its service, and asking for it by hand (PANT-4312, s45-after).
// Fixed words, times and counts only: what the transcript says is in the call it is stored in.

import type { MeetingPlatform } from '../../contracts/meeting.js';
import type { SwitchAnswer } from '../../contracts/meeting-transcript.js';
import type { Store } from '../../store/sqlite.js';
import { machineTimeZone } from '../chat/time.js';
import { serviceName } from '../platform-names.js';
import { objectionTo } from '../way-claims.js';
import { OBJECTION_TEXT } from '../ways-list.js';
import { ASK_AGAIN_MS, type NoTranscript, type TranscriptRow, type TranscriptState, transcriptOf } from './store.js';

/** What came of asking the service to write a transcript by itself (PANT-4313), and what works without. */
export const SWITCH_SAYS: Record<Exclude<SwitchAnswer, 'done'>, string> = {
  not_included:
    'Your Google plan does not include transcripts, so Google writes none. Everything else goes on: your receptionist hears the meeting itself where it can go in.',
  still_on:
    'Google did not confirm that it is off, so take it that it is still on and Google goes on writing transcripts in this room.',
  refused:
    'Google did not allow it. Either somebody else organises this meeting, or your Google plan or its administrator does not allow transcripts. Whoever organises it can still turn on transcripts in the meeting, if their plan has them, and your receptionist can still hear the meeting itself.',
  no_permission:
    'Cardea may not change your Google meetings yet. Open Calendar in Cardea, choose Google, and give that one right. Reading transcripts goes on without it.',
  sign_in_ended: "Cardea's permission at Google has ended. Give it again: Calendar in Cardea, then Google.",
  api_off:
    'The Google Meet API is not enabled for your client. Enable it in Google Cloud, in the project of your client.',
  unreachable: 'Google did not answer as expected. Nothing is known to have changed; try again in a few minutes.',
};
export const SWITCHED = {
  on: 'Google writes a transcript of the meetings in this room by itself, and tells everybody in them. It stays on for this room, also for later meetings there, until you turn it off here.',
  off: 'Google no longer writes a transcript in this room by itself. Somebody in the meeting can still turn it on.',
} as const;

export interface TranscriptStatus {
  state: TranscriptState | 'none';
  /** The state in the operator's words. */
  says: string;
  /** What deleting the meeting does not delete; null while nothing was fetched. */
  stays: string | null;
  tries: number;
  nextAt: string | null;
  until: string | null;
  /** How many lines were stored, and the call they are in; null when nothing was fetched. */
  lines: number | null;
  callId: string | null;
  /** The operator may have it looked for now. */
  canAsk: boolean;
}

const WHY: Readonly<Record<NoTranscript, (service: string) => string>> = {
  transcription_off: (s) =>
    `transcription was off in ${s} for this meeting. Whoever runs the meeting turns it on there; where that cannot be found, their plan has none`,
  no_right: (s) => `the account you connected may not read ${s}'s transcript of this meeting`,
  plan_has_none: (s) => `the ${s} plan of this meeting makes no transcripts`,
  sign_in_ended: (s) =>
    `Cardea's permission to read ${s}'s transcripts is missing or has ended. Give it again: Calendar in Cardea, then Google`,
  api_off: (s) =>
    `the ${s} API is not enabled for your client. Enable it in the project of your client, then look again`,
  not_in_time: (s) =>
    `${s} did not have it ready within a day. Some services show it only to whoever organised the meeting`,
  unreachable: (s) => `${s} could not be reached within a day`,
  busy: (s) => `${s} had too many requests from your client and gave nothing within a day`,
  provider_error: (s) => `${s} had an error of its own each time Cardea asked, for a day`,
  not_understood: (s) =>
    `${s} answered in a way this Cardea does not understand. Nothing was taken; a newer Cardea may`,
  not_held: (s) =>
    `${s} shows people in that room around that time, but not that they came for this meeting, so nothing is taken`,
  earlier_no: (s) =>
    `somebody said no in the meeting before this one, and ${s} shows one session for both, so nothing is taken`,
  not_set_up: (s) => `nothing is connected that can read ${s}'s transcripts`,
  empty: (s) => `${s}'s transcript has nothing in it that was said in this meeting`,
  another_entry: () =>
    'nothing is fetched for this entry of the meeting: something else of yours was in there, or somebody there said no',
  not_checked: () =>
    'the records of another of your receptionists could not be read within a day, so whether somebody said no is not known',
  off: () => 'recording was off or was stopped in this meeting, or somebody in it was forgotten since',
};

/** From when to when the stored lines are, in words, where the rest was left out. */
async function takenOf(db: Pick<Store, 'get'>, meetingId: string): Promise<string> {
  const at = await db.get<{ first: number | null; last: number | null }>(
    `select min(unixepoch(c.started_at, 'subsec') * 1000 + t.at_ms) as first,
            max(unixepoch(c.started_at, 'subsec') * 1000 + t.at_ms) as last
       from call_turns t join calls c on c.id = t.call_id where c.meeting_id = ? and t.source is not null`,
    [meetingId],
  );
  if (at === undefined || at.first === null || at.last === null) return '';
  const clock = (ms: number) =>
    new Date(ms).toLocaleTimeString('en-GB', { timeZone: machineTimeZone(), hour: '2-digit', minute: '2-digit' });
  return ` Only what was said from ${clock(Number(at.first))} to ${clock(Number(at.last))} is taken; the rest of it may be of another meeting in that room, or was not in this meeting's time.`;
}

const mayAsk = (row: TranscriptRow, now: number): boolean =>
  row.link !== null &&
  (row.state === 'waiting' || row.state === 'own_words' || (row.state === 'not_there' && row.reason !== 'off')) &&
  (row.until === null || now < Date.parse(row.until));

export async function transcriptStatus(
  db: Pick<Store, 'get'>,
  meeting: { id: string; platform: MeetingPlatform },
  now: number,
): Promise<TranscriptStatus> {
  const service = serviceName(meeting.platform);
  const row = await transcriptOf(db, meeting.id);
  const objection = await objectionTo(db, meeting.id);
  const found = await db.get<{ call_id: string | null; lines: number }>(
    `select max(f.call_id) as call_id, (select count(*) from call_turns t join calls c on c.id = t.call_id
        where c.meeting_id = ?1 and t.source is not null) as lines from meeting_transcript_found f where f.meeting_id = ?1`,
    [meeting.id],
  );
  const taken = row?.reason === 'cut' ? await takenOf(db, meeting.id) : '';
  const fetched = found?.call_id !== null && found?.call_id !== undefined;
  const until =
    row?.not_after == null || row.state === 'planned' || row.reason === 'off' || row.reason === 'another_entry'
      ? ''
      : ' Nothing is fetched from after it was taken out, or had to go by your settings.';
  const say = (): string => {
    if (row === undefined)
      return objection === undefined
        ? `${upper(service)}'s own transcript is not looked for: nothing was set up for it when the meeting was joined.`
        : OBJECTION_TEXT[objection];
    switch (row.state) {
      case 'planned':
        return `Once the meeting is over, ${service}'s own transcript is looked for if Cardea missed anything.`;
      case 'waiting':
        return `Cardea is looking for ${service}'s own transcript, for up to a day after the meeting.${until}`;
      case 'found':
        return Number(found?.lines) === 0
          ? `${upper(service)}'s own transcript was read. It has nothing for what Cardea missed.${until}`
          : `What Cardea did not hear is from ${service}'s own transcript. Each of those lines says so.${taken}${until}`;
      case 'own_words':
        return `Cardea heard this meeting itself, so ${service}'s own transcript was not fetched.${until}`;
      case 'objected':
        return objection === undefined ? OBJECTION_TEXT.refused : OBJECTION_TEXT[objection];
      case 'not_there':
        return `There is no transcript from ${service}: ${WHY[row.reason === null || row.reason === 'cut' ? 'not_in_time' : row.reason](service)}.`;
    }
  };
  return {
    state: row?.state ?? 'none',
    says: say(),
    stays: fetched
      ? `Deleting this meeting deletes what was fetched here. The file at ${service} stays until it is deleted there.`
      : null,
    tries: Number(row?.tries ?? 0),
    nextAt: row?.state === 'waiting' ? row.next_at : null,
    until: row?.state === 'waiting' ? row.until : null,
    lines: fetched ? Number(found?.lines) : null,
    callId: fetched ? (found?.call_id ?? null) : null,
    canAsk: row !== undefined && objection === undefined && mayAsk(row, now),
  };
}

const upper = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

/** Has it looked for at the next round. It asks no oftener than every few minutes, and never after a person's no. */
export async function askForTranscript(
  db: Store,
  meeting: { id: string; platform: MeetingPlatform },
  now: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return db.transaction(async (tx) => {
    const status = await transcriptStatus(tx, meeting, now);
    if (!status.canAsk) {
      const late = status.state === 'own_words' || status.state === 'not_there' || status.state === 'waiting';
      return {
        ok: false,
        reason: `${status.says}${late ? ' It cannot be asked for any more.' : ''}`,
      };
    }
    const row = await transcriptOf(tx, meeting.id);
    if (row === undefined) return { ok: false, reason: status.says };
    const since = now - Date.parse(row.updated_at);
    if ((Number(row.tries) > 0 || Number(row.asked) === 1) && since < ASK_AGAIN_MS)
      return { ok: false, reason: 'It was asked for a moment ago. Ask again in five minutes.' };
    const at = new Date(now).toISOString();
    await tx.run(
      `update meeting_transcripts set state = 'waiting', reason = null, asked = 1, next_at = ?, updated_at = ?
         where meeting_id = ?`,
      [at, at, meeting.id],
    );
    return { ok: true };
  });
}
