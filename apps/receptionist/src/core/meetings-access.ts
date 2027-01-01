// One receptionist's meetings as the operations and the running side reach them: its own file opened,
// its settings read, the limits asked, and one audit row for what the operator did. Refusals are fixed
// text: no link, number, title or address is in one.
import type { HomePath } from '../home/resolve.js';
import { MEETING_ACTION, type MeetingAction, writeAudit } from '../log/audit.js';
import type { Quiet } from '../meetings/behaviour/behaviour.js';
import { dialInCountries } from '../meetings/joiners.js';
import { noteRunQuiet } from '../meetings/live-transcript.js';
import { type LimitReason, limitOf, type PolicyDay, type Ways, wayInOf } from '../meetings/policy.js';
import { type HandWay, withinPolicy } from '../meetings/ways.js';
import type { ChangeBy } from '../operations/types.js';
import { meetingsOf, type SettingsDocument } from '../settings/schema.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';

/** A refusal the operator reads; thrown inside a transaction it also undoes what the transaction did. */
export class MeetingRefusal extends Error {
  override name = 'MeetingRefusal';
}

export const LIMIT_TEXT: Readonly<Record<LimitReason, string>> = Object.freeze({
  cancelled: 'it was cancelled.',
  no_way_in: 'the receptionist has no way into it: no joiner for its link, and no phone channel that dials in.',
  dial_in_off:
    'the receptionist may not call meetings yet. To allow it, run cardea settings set <receptionist> meetings.dial_in.allowed true (Settings shows the command too).',
  number_not_allowed:
    'the receptionist may not call its number (meetings.dial_in.allowed_countries says which countries it may call).',
  too_late: 'it is over, or it started too long ago (meetings.late_join_minutes).',
  busy: 'the receptionist is in another meeting, or will be, at that time.',
  daily_cap: 'the receptionist already has as many meetings that day as it may join (meetings.max_joins_per_day).',
});

/** Why a meeting that waits for a yes to the last call is not approved by one that does not name it. */
export const LAST_CALL_NEEDED =
  'This meeting would take the last call your phone account holds: whoever calls you meanwhile gets no ring. Approve it with that (--last-call, or last_call: true).';

/** Why a meeting cannot be given the last call: it is not one this receptionist calls. */
export const NO_CALL_TO_TAKE =
  'There is no call to allow: this receptionist does not call this meeting over a Plivo line. The meeting needs a number, and calling meetings must be allowed (meetings.dial_in.allowed).';

/** Why a meeting that can only be called waits, on an account that holds one call at a time (PANT-4256). */
export const LAST_CALL_TEXT =
  'its number is the only way in, and that call would be the last one your phone account holds: whoever calls you meanwhile gets no ring. Allow that for this meeting (--last-call, or the box under Join a meeting), or raise phone_calls_at_once to what your account holds.';

/** Throws when a limit of the join policy stops this join; what the operator asks for obeys them too. */
export function assertJoinable(
  meeting: { startsAt: number; endsAt: number; way: HandWay },
  document: SettingsDocument,
  ways: Ways,
  day: PolicyDay,
  now: number,
): void {
  const wayIn = wayInOf(withinPolicy(meeting.way, dialInCountries(document)), ways);
  const { startsAt, endsAt } = meeting;
  const limit = limitOf({ startsAt, endsAt, wayIn, cancelled: false }, meetingsOf(document), day, now);
  if (limit !== undefined) throw new MeetingRefusal(`The meeting cannot be joined: ${LIMIT_TEXT[limit]}`);
}

/** Runs `run` on the receptionist's own file. */
export async function withReceptionistFile<T>(
  home: HomePath,
  slug: Slug,
  run: (store: ReceptionistStore) => Promise<T>,
): Promise<T> {
  const file = await openReceptionistFile(home, slug);
  try {
    return await run(file.store);
  } finally {
    await file.close();
  }
}

/** What the operator did about one meeting, as one audit row: the action, the meeting and the caller. */
export async function auditMeeting(
  tx: Store,
  receptionistId: string,
  action: MeetingAction,
  meetingId: string,
  /** `voice`: said in the room, and carried out by the service itself. */
  by: ChangeBy | 'voice',
): Promise<void> {
  const row = { kind: MEETING_ACTION, receptionistId, subjectId: meetingId, action } as const;
  if (by === 'voice') {
    await writeAudit(tx, { ...row, actor: 'system' });
    return;
  }
  await writeAudit(tx, {
    ...row,
    actor: by.actor,
    surface: by.via,
    via: by.via,
    ...(by.client === undefined ? {} : { client: by.client }),
    ...(by.tokenId === undefined ? {} : { tokenId: by.tokenId }),
  });
}

/**
 * Quiet in this meeting (PANT-4524), or no longer (undefined), whoever said so and wherever: stored for a return
 * and a restart, with one audit row. Whether that was a change.
 */
export async function storeQuiet(
  tx: Store,
  { receptionistId, meetingId }: { receptionistId: string; meetingId: string },
  quiet: Quiet | undefined,
  by: ChangeBy | 'voice',
  now: number,
  /** Lifted by a voice in the room: how sure it was that this was the operator. */
  lifted?: 'confirmed' | 'likely',
): Promise<boolean> {
  if (!(await noteRunQuiet(tx, meetingId, quiet, now, lifted))) return false;
  await auditMeeting(tx, receptionistId, quiet === undefined ? 'quiet_lifted' : `quiet_${quiet.kind}`, meetingId, by);
  return true;
}
