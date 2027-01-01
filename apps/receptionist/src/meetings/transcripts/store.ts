// Where a meeting's transcript at its service stands (PANT-4312, migration 0096), and how what was found gets into the
// records. Everything found is a stranger's text: stored as text, with the adapter it came from on every line.

import { cleanText } from '../../calls/message.js';
import { TRANSCRIPT_CHANNEL } from '../../calls/sourced.js';
import type { ServiceTranscript, TranscriptFailure, TranscriptMissing } from '../../contracts/meeting-transcript.js';
import { newOpaqueId, writeAudit } from '../../log/audit.js';
import { ensureContactSalt } from '../../store/contact-salt.js';
import type { ReceptionistStore } from '../../store/receptionist-store.js';
import type { Store } from '../../store/sqlite.js';
import { meetingContact } from '../contact.js';
import { objectionTo } from '../way-claims.js';
import type { OwnTime } from './own.js';

export type TranscriptState = 'planned' | 'waiting' | 'found' | 'not_there' | 'own_words' | 'objected';

/** Why there is none in the end. */
export type NoTranscript =
  | Exclude<TranscriptMissing, 'not_ready' | 'withdrawn'>
  | TranscriptFailure
  | 'not_in_time'
  | 'not_set_up'
  | 'empty'
  | 'off'
  /** Another entry for the same meeting decides: something of yours was in there under it, or somebody said no. */
  | 'another_entry'
  /** The records of another receptionist could not be read for the whole day, so a no there is not ruled out. */
  | 'not_checked';

const MINUTE = 60_000;
/** How long it is looked for after the meeting. */
export const LOOK_FOR_MS = 24 * 60 * MINUTE;
/** The records of the meeting itself are written first. */
export const SETTLE_MS = 2 * MINUTE;
/** What comes between one try and the next; the last one repeats. */
const PAUSES_MIN = [3, 5, 10, 20, 40, 60, 90, 120];
export const pauseAfter = (tries: number): number =>
  (PAUSES_MIN[Math.min(tries, PAUSES_MIN.length) - 1] ?? 120) * MINUTE;
/** The operator may ask by hand once in this time. */
export const ASK_AGAIN_MS = 5 * MINUTE;

/** The most one meeting may bring: a day of talk, and no more than a page can show. */
const MAX_LINES = 20_000;
const MAX_TEXT = 4_000;
const MAX_SPEAKER = 120;

export interface TranscriptRow {
  meeting_id: string;
  link: string | null;
  state: TranscriptState;
  /** Of a found one only `cut`: a part of it was left out, as not of this meeting. */
  reason: NoTranscript | 'cut' | null;
  asked: number;
  tries: number;
  over_at: string | null;
  next_at: string | null;
  until: string | null;
  /** Nothing that was said later is fetched. */
  not_after: string | null;
  updated_at: string;
}

export const transcriptOf = (db: Pick<Store, 'get'>, meetingId: string): Promise<TranscriptRow | undefined> =>
  db.get<TranscriptRow>('select * from meeting_transcripts where meeting_id = ?', [meetingId]);

/** The links that are kept no longer: a day after the meeting, whatever came of the looking. */
const LATE = "link is not null and (until <= ?1 or (until is null and state <> 'planned' and updated_at <= ?2))";
const dayBefore = (at: string): string => new Date(Date.parse(at) - LOOK_FOR_MS).toISOString();

/** Whether anything is to be done now, so that a look costs one read. */
export async function anythingDue(db: Pick<Store, 'get'>, at: string): Promise<boolean> {
  return (
    (await db.get(
      `select 1 from meeting_transcripts where (state = 'waiting' and (next_at is null or next_at <= ?1))
         or (${LATE}) limit 1`,
      [at, dayBefore(at)],
    )) !== undefined
  );
}

export const dueTranscripts = (db: Pick<Store, 'all'>, at: string): Promise<TranscriptRow[]> =>
  db.all<TranscriptRow>(
    `select * from meeting_transcripts where state = 'waiting' and link is not null and (next_at is null or next_at <= ?)
       order by over_at`,
    [at],
  );

/** A link is kept only while it may still be needed. */
export const forgetLateLinks = (db: Store, at: string) =>
  db.run(
    `update meeting_transcripts set link = null, next_at = null,
         reason = case state when 'waiting' then 'not_in_time' else reason end,
         state = case state when 'waiting' then 'not_there' else state end where ${LATE}`,
    [at, dayBefore(at)],
  );

/** The turn of one look: true for the one that wrote it, so two of them never ask for the same meeting at once. */
export async function takeTurn(db: Store, row: TranscriptRow, now: number, nextAt: number): Promise<boolean> {
  const taken = await db.run(
    `update meeting_transcripts set tries = tries + 1, next_at = ?, updated_at = ?
       where meeting_id = ? and state = 'waiting' and tries = ? and next_at is ?`,
    [new Date(nextAt).toISOString(), new Date(now).toISOString(), row.meeting_id, row.tries, row.next_at],
  );
  return taken.changes === 1;
}

/** Ends the looking, or says until when it goes on. Never over a person's no, and never over what was found. */
export const settle = (
  db: Store,
  meetingId: string,
  now: number,
  to:
    | { state: 'waiting'; nextAt: number; until?: number }
    | { state: 'not_there'; reason: NoTranscript }
    | { state: 'own_words'; until: number },
) =>
  db.run(
    `update meeting_transcripts set state = ?, reason = ?, next_at = ?, until = coalesce(?, until), updated_at = ?,
         link = case when ?2 in ('off', 'another_entry') then null else link end
       where meeting_id = ? and state = 'waiting'`,
    [
      to.state,
      to.state === 'not_there' ? to.reason : null,
      to.state === 'waiting' ? new Date(to.nextAt).toISOString() : null,
      'until' in to && to.until !== undefined ? new Date(to.until).toISOString() : null,
      new Date(now).toISOString(),
      meetingId,
    ],
  );

/** What Cardea does not have of a meeting in its own words. */
export type Lacks =
  /** The records of it are not written yet, or somebody still captures it on this computer. */
  | { kind: 'not_yet' }
  /** Recording was off or was stopped: nothing is brought in by another way. */
  | { kind: 'off' }
  | { kind: 'nothing' }
  | { kind: 'all' }
  | { kind: 'gaps'; gaps: { callId: string; startedAt: number; fromMs: number; toMs: number | null }[] };

export async function lacks(db: Pick<Store, 'get' | 'all'>, meetingId: string): Promise<Lacks> {
  const open = await db.get(
    `select 1 from meeting_live where meeting_id = ?1
       union all select 1 from meeting_captures where meeting_id = ?1 and stopped_at is null limit 1`,
    [meetingId],
  );
  if (open !== undefined) return { kind: 'not_yet' };
  // Stopped and started again, the call reads as recorded; the time between is still nobody's to bring in.
  const row = await db.get<{ stopped: number; not_after: string | null }>(
    'select stopped, not_after from meeting_transcripts where meeting_id = ?',
    [meetingId],
  );
  if (Number(row?.stopped) === 1) return { kind: 'off' };
  const notAfter = row?.not_after == null ? Number.POSITIVE_INFINITY : Date.parse(row.not_after);
  const calls = await db.all<{ id: string; started_at: string; recording_state: string; words: number }>(
    `select c.id, c.started_at, c.recording_state,
            exists (select 1 from call_turns t where t.call_id = c.id and t.role = 'party' and t.source is null) as words
       from calls c where c.meeting_id = ? and c.channel_id <> ?`,
    [meetingId, TRANSCRIPT_CHANNEL],
  );
  if (calls.some((call) => call.recording_state !== 'on')) return { kind: 'off' };
  const heard = calls.filter((call) => Number(call.words) === 1);
  if (heard.length === 0) return { kind: 'all' };
  const gaps = [];
  for (const call of heard) {
    const rows = await db.all<{ from_ms: number; to_ms: number | null }>(
      'select from_ms, to_ms from call_gaps where call_id = ? order by idx',
      [call.id],
    );
    const startedAt = Date.parse(call.started_at);
    for (const { from_ms, to_ms } of rows) {
      if (startedAt + from_ms >= notAfter) continue;
      // Heard again in another conversation of the same meeting (a recording on this computer): it ends there.
      const next = heard
        .map((other) => Date.parse(other.started_at) - startedAt)
        .filter((at) => at >= from_ms && at > 0);
      const ends = [...(to_ms === null ? [] : [to_ms]), ...next];
      gaps.push({ callId: call.id, startedAt, fromMs: from_ms, toMs: ends.length === 0 ? null : Math.min(...ends) });
    }
  }
  return gaps.length === 0 ? { kind: 'nothing' } : { kind: 'gaps', gaps };
}

interface CleanLine {
  at: number;
  text: string;
  speaker: string | null;
}

/** The lines as they may be stored: plain text of this meeting only, in the order they were said. */
function cleanLines(found: readonly ServiceTranscript[], from: number, to: number): CleanLine[] {
  return found
    .flatMap(({ lines }) => lines)
    .flatMap((line): CleanLine[] => {
      const text = cleanText(line.text, MAX_TEXT);
      if (text === undefined || !Number.isFinite(line.at) || line.at < from || line.at >= to) return [];
      return [{ at: Math.round(line.at), text, speaker: cleanText(line.speaker, MAX_SPEAKER) ?? null }];
    })
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_LINES);
}

async function addLines(tx: Store, callId: string, startedAt: number, lines: readonly CleanLine[], source: string) {
  const last = await tx.get<{ idx: number | null }>('select max(idx) as idx from call_turns where call_id = ?', [
    callId,
  ]);
  let idx = Number(last?.idx ?? -1);
  for (const { at, text, speaker } of lines) {
    idx += 1;
    await tx.run(
      `insert into call_turns (call_id, idx, role, text, speaker, at_ms, source) values (?, ?, 'party', ?, ?, ?, ?)`,
      [callId, idx, text, speaker, Math.max(0, at - startedAt), source],
    );
  }
}

/** The notes of a call are written again from all its lines. The ones there are stay until then (call-notes.ts). */
async function notesFrom(tx: Store, callId: string) {
  await tx.run(
    `insert into call_notes (call_id) values (?) on conflict (call_id) do update set state = 'waiting', failures = 0`,
    [callId],
  );
}

/**
 * Stores what a service had, in one write that asks once more whether it may: a person's no, or a meeting that is gone,
 * leaves nothing behind. Only what Cardea lacks is kept: everything when it has no words of its own or the operator
 * asked for it, else the lines of the gaps. A transcript that is stored already adds nothing.
 */
export async function keepTranscripts(
  store: ReceptionistStore,
  meetingId: string,
  adapterId: string,
  found: readonly ServiceTranscript[],
  own: Pick<OwnTime, 'from' | 'to'>,
  now: number,
): Promise<'stored' | 'empty' | 'dropped'> {
  const salt = await ensureContactSalt(store);
  return store.transaction(async (tx) => {
    const row = await transcriptOf(tx, meetingId);
    const meeting = await tx.get<{ event_uid: string }>('select event_uid from meetings where id = ?', [meetingId]);
    if (row?.state !== 'waiting' || meeting === undefined || (await objectionTo(tx, meetingId)) !== undefined)
      return 'dropped';
    const missing = await lacks(tx, meetingId);
    if (missing.kind === 'off' || missing.kind === 'not_yet') return 'dropped';
    if (missing.kind === 'nothing' && Number(row.asked) === 0) return 'dropped';

    const known = new Set(
      (
        await tx.all<{ service_id: string }>(
          'select service_id from meeting_transcript_found where meeting_id = ? and adapter_id = ?',
          [meetingId, adapterId],
        )
      ).map(({ service_id }) => service_id),
    );
    const fresh = [...new Map(found.map((one) => [one.id, one])).values()].filter(({ id }) => !known.has(id));
    const at = new Date(now).toISOString();
    // Whatever the adapter handed over: only this meeting's own time, and nothing from after it was taken out.
    const notAfter = row.not_after === null ? own.to : Date.parse(row.not_after);
    const lines = cleanLines(fresh, own.from, Math.min(own.to, notAfter));
    const left = fresh.some((one) => one.cut === true) || lines.length < fresh.flatMap((one) => one.lines).length;
    // Of a gap that was over again only its own lines were wanted.
    const cut = left && (missing.kind !== 'gaps' || missing.gaps.some(({ toMs }) => toMs === null));
    const [first] = lines;
    const lastLine = lines.at(-1);
    if (first === undefined || lastLine === undefined) return 'empty';

    let callId: string;
    if (missing.kind === 'gaps') {
      callId = missing.gaps[0]?.callId as string;
      for (const id of new Set(missing.gaps.map((gap) => gap.callId))) {
        const gaps = missing.gaps.filter((gap) => gap.callId === id);
        const startedAt = gaps[0]?.startedAt as number;
        const within = lines.filter((line) => {
          const into = line.at - startedAt;
          return gaps.some(({ fromMs, toMs }) => into >= fromMs && (toMs === null || into < toMs));
        });
        if (within.length === 0) continue;
        await addLines(tx, id, startedAt, within, adapterId);
        await notesFrom(tx, id);
      }
    } else {
      callId = newOpaqueId();
      const startedAt = new Date(first.at).toISOString();
      const endedAt = new Date(lastLine.at).toISOString();
      const outcome = { kind: 'ended', why: 'completed' } as const;
      await tx.run(
        `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash,
           outcome_kind, outcome_json, counters_json, recording_state, meeting_id, recording_mode)
           values (?, ?, ?, ?, ?, ?, 'none', 'none', ?, ?, '{}', 'on', ?, 'transcript_only')`,
        [
          callId,
          meetingContact(salt, { eventUid: meeting.event_uid }).contactId,
          startedAt,
          endedAt,
          TRANSCRIPT_CHANNEL,
          adapterId,
          outcome.kind,
          JSON.stringify(outcome),
          meetingId,
        ],
      );
      await addLines(tx, callId, first.at, lines, adapterId);
      // Asked for beside Cardea's own words: the notes are made from those already, and are not made a second time.
      if (missing.kind === 'all') await notesFrom(tx, callId);
      await writeAudit(tx, {
        kind: 'call_recorded',
        actor: 'system',
        receptionistId: store.receptionistId,
        at,
        subjectId: callId,
        outcomeKind: outcome.kind,
        runtimeId: adapterId,
        modelId: 'none',
      });
    }
    for (const { id, lines: all } of fresh) {
      await tx.run(
        `insert into meeting_transcript_found (meeting_id, adapter_id, service_id, call_id, lines, found_at)
           values (?, ?, ?, ?, ?, ?)`,
        [meetingId, adapterId, id, callId, all.length, at],
      );
    }
    await tx.run(
      `update meeting_transcripts set state = 'found', reason = ?, link = null, next_at = null, updated_at = ?
         where meeting_id = ?`,
      [cut ? 'cut' : null, at, meetingId],
    );
    return 'stored';
  });
}
