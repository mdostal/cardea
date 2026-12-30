// Looks for a meeting's transcript at its service (PANT-4312, s45-after): from the end of the meeting, for a day, with
// growing pauses, and only while there is something Cardea lacks. When and how often is written down before the service
// is asked, so a restart asks no sooner and no more often, and a crash in the middle costs one try. A person's no ends
// it here, before every question and once more in the write that would store the answer.
import { isDeepStrictEqual } from 'node:util';
import type { MeetingTranscripts, TranscriptAnswer } from '../../contracts/meeting-transcript.js';
import type { ReceptionistStore } from '../../store/receptionist-store.js';
import { createMeetingStore, type MeetingReason, type StoredMeeting } from '../store.js';
import { entriesBeside, objectionTo, objectTo, wordOfTwins } from '../way-claims.js';
import { type OwnTime, ownTime } from './own.js';
import {
  dueTranscripts,
  forgetLateLinks,
  keepTranscripts,
  LOOK_FOR_MS,
  lacks,
  type NoTranscript,
  pauseAfter,
  SETTLE_MS,
  settle,
  type TranscriptRow,
  takeTurn,
} from './store.js';

/** After these the meeting may well have gone on, so its planned end counts. */
const MAY_GO_ON: ReadonlySet<MeetingReason | null> = new Set([
  'max_minutes',
  'silent',
  'operator',
  'drain',
  'lost',
  'room_failed',
  'cancelled',
]);

const mayHaveGoneOn = (meeting: StoredMeeting) => meeting.state === 'failed' || MAY_GO_ON.has(meeting.reason);

/** When the meeting is over as far as Cardea knows; the end of one joined by hand was never planned. */
export function endOf(meeting: StoredMeeting, overAt: number): number {
  return meeting.origin === 'invitation' && mayHaveGoneOn(meeting)
    ? Math.max(overAt, Date.parse(meeting.endsAt))
    : overAt;
}

export interface OpenedTranscripts {
  id: string;
  transcripts: MeetingTranscripts;
}

export interface LookDeps {
  now(): number;
  signal: AbortSignal;
  /** The adapters for the service of this meeting, in order; empty when none is set up any more. */
  open(meeting: StoredMeeting): Promise<{ opened: OpenedTranscripts[]; close(): Promise<void> }>;
  /** How long one question may take. Default: a minute. */
  askMs?: number;
}

const ASK_MS = 60_000;
const NOT_CHECKED = { state: 'not_there', reason: 'not_checked' } as const;

async function ask(
  { transcripts }: OpenedTranscripts,
  row: TranscriptRow,
  meeting: StoredMeeting,
  own: OwnTime,
  deps: LookDeps,
): Promise<TranscriptAnswer> {
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(deps.askMs ?? ASK_MS)]);
  try {
    // One that does not listen to the signal holds nobody up.
    return await Promise.race([
      transcripts.find({
        platform: meeting.platform,
        link: row.link as string,
        own,
        signal,
      }),
      new Promise<TranscriptAnswer>((resolve) => {
        const late = () => resolve({ kind: 'failed', reason: 'unreachable' });
        if (signal.aborted) late();
        else signal.addEventListener('abort', late, { once: true });
      }),
    ]);
  } catch {
    return { kind: 'failed', reason: 'not_understood' };
  }
}

/**
 * What was decided under another entry for the same room at that time counts here too: a no, and "not after". While the
 * file of another receptionist cannot be read, nobody knows: nothing is fetched, and it is looked at again. To go on it
 * answers which time in the room is this meeting's.
 */
async function heedTwins(
  store: ReceptionistStore,
  meeting: StoredMeeting,
  overAt: number,
  now: number,
  until: number,
): Promise<OwnTime | undefined> {
  const { id } = meeting;
  let unread = false;
  const { why, notAfter } = await wordOfTwins(store, id, store, () => (unread = true));
  if (why !== undefined) {
    await settle(store, id, now, { state: 'not_there', reason: 'another_entry' });
    return undefined;
  }
  const startsAt = Date.parse(meeting.startsAt);
  const others = await entriesBeside(store, id, startsAt, () => (unread = true));
  if (unread) {
    const nextAt = Math.min(until, now + pauseAfter(1));
    await settle(store, id, now, now < until ? { state: 'waiting', nextAt, until } : NOT_CHECKED);
    return undefined;
  }
  if (notAfter !== undefined)
    await store.run(
      'update meeting_transcripts set not_after = min(coalesce(not_after, ?1), ?1) where meeting_id = ?2',
      [notAfter, id],
    );
  const known = await store.get<{ since: string | null; not_after: string | null }>(
    `select (select not_after from meeting_transcripts where meeting_id = ?1) as not_after, min(at) as since from (
       select at from meeting_states where meeting_id = ?1 and state = 'in_meeting'
         union all select started_at from meeting_captures where meeting_id = ?1)`,
    [id],
  );
  const time = (at: string | null | undefined) => (at == null ? undefined : Date.parse(at));
  return ownTime(
    {
      byHand: meeting.origin === 'operator',
      startsAt,
      endsAt: Date.parse(meeting.endsAt),
      overAt,
      wentOn: mayHaveGoneOn(meeting),
      since: time(known?.since),
      notAfter: time(known?.not_after),
    },
    others,
  );
}

async function lookOnce(store: ReceptionistStore, row: TranscriptRow, deps: LookDeps): Promise<void> {
  const id = row.meeting_id;
  const now = deps.now();
  const meeting = await createMeetingStore(store, deps.now).get(id);
  if (meeting === undefined) return;
  const overAt = Date.parse(row.over_at ?? row.updated_at);
  const over = endOf(meeting, overAt);
  const until = row.until === null ? over + LOOK_FOR_MS : Date.parse(row.until);
  const asked = Number(row.asked) === 1;
  if (now < overAt + SETTLE_MS) {
    await settle(store, id, now, { state: 'waiting', nextAt: overAt + SETTLE_MS, until });
    return;
  }
  if ((await heedTwins(store, meeting, overAt, now, until)) === undefined) return;
  const missing = await lacks(store, id);
  if (missing.kind === 'off') return void (await settle(store, id, now, { state: 'not_there', reason: 'off' }));
  if (missing.kind === 'nothing' && !asked) return void (await settle(store, id, now, { state: 'own_words', until }));
  // A recording on this computer goes on for as long as it does; a day later nothing is looked for any more.
  if (missing.kind === 'not_yet' && now < until)
    return void (await settle(store, id, now, { state: 'waiting', nextAt: Math.min(until, now + SETTLE_MS), until }));
  if (now < over + SETTLE_MS && !asked)
    return void (await settle(store, id, now, { state: 'waiting', nextAt: over + SETTLE_MS, until }));

  const last = now >= until;
  const tries = Number(row.tries) + 1;
  if (row.until === null)
    await store.run('update meeting_transcripts set until = ? where meeting_id = ?', [
      new Date(until).toISOString(),
      id,
    ]);
  const next = Math.min(until, now + pauseAfter(tries));
  if (!(await takeTurn(store, row, now, last ? now + LOOK_FOR_MS : next))) return;

  let reason: NoTranscript = 'not_set_up';
  let wait = 0;
  let later = false;
  const { opened, close } = await deps.open(meeting);
  try {
    for (const one of opened) {
      if (deps.signal.aborted) return;
      // Somebody may have said no since the last question.
      const heed = async () =>
        (await objectionTo(store, id)) === undefined
          ? await heedTwins(store, meeting, overAt, deps.now(), until)
          : undefined;
      const own = await heed();
      if (own === undefined) return;
      const answer = await ask(one, row, meeting, own, deps);
      if (deps.signal.aborted) return;
      if (answer.kind === 'found') {
        const still = await heed();
        if (still === undefined) return;
        if (!isDeepStrictEqual(still, own)) {
          // What is known of the room changed on the way: this answer was cut for another time.
          later = true;
          reason = 'not_in_time';
          continue;
        }
        const kept = await keepTranscripts(store, id, one.id, answer.transcripts, own, deps.now());
        if (kept !== 'empty') return;
        reason = 'empty';
      } else if (answer.kind === 'failed') {
        later = true;
        reason = answer.reason;
        wait = Math.max(wait, answer.retryAfterMs ?? 0);
      } else if (answer.reason === 'withdrawn') {
        await objectTo(store, id, 'right_withdrawn', deps.now());
        return;
      } else if (answer.reason === 'not_ready') {
        later = true;
        reason = 'not_in_time';
      } else if (!later) {
        reason = answer.reason;
      }
    }
  } finally {
    await close();
  }
  const nextAt = Math.max(next, Math.min(until, now + wait));
  // Nothing set up may be a connection that is being changed: it is worth another look within the day.
  if ((later || opened.length === 0) && !last) await settle(store, id, deps.now(), { state: 'waiting', nextAt });
  else await settle(store, id, deps.now(), { state: 'not_there', reason });
}

/** One look at every meeting of a receptionist whose turn it is. One that fails does not keep the others waiting. */
export async function lookForTranscripts(store: ReceptionistStore, deps: LookDeps): Promise<void> {
  const at = new Date(deps.now()).toISOString();
  for (const row of await dueTranscripts(store, at)) {
    if (deps.signal.aborted) return;
    try {
      await lookOnce(store, row, deps);
    } catch {
      // Its next try is written down already. Never logged: an error may quote what was asked.
    }
  }
  await forgetLateLinks(store, at);
}
