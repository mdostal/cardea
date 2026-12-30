// The retention sweep (plan section 4.9). Everything is kept until the operator sets a period. Then
// what is older is deleted: the words of a call (its turns, events and summary; the row keeps the
// outcome), its recordings, and contacts nobody gave a relation to that have been idle for the period.
// Meetings have a period of their own, `meetings.keep_days`.
// The plan is made first and then carried out, so a dry run reports what a run would delete.
import { scrubIndex } from '../calls/find-index.js';
import { inTurn } from '../calls/in-turn.js';
import { indexLine } from '../calls/recall-index.js';
import { forgetGoneMeetingPeople } from '../contacts-outbox/meeting-forget.js';
import { RETENTION_SWEPT, writeAudit } from '../log/audit.js';
import { countPastMeetings, purgePastMeetings } from '../meetings/store.js';
import { addressIds } from '../outgoing/record.js';
import { LocalRecordings } from '../recording/local-recordings.js';
import { expireHeldReplies } from '../replies/store.js';
import { clearWriteAheadLog, type Store } from '../store/sqlite.js';
import { type DataScope, eraseFound, finishAsked, NOTES } from './erase.js';
import { idsWithWork } from './messages.js';
import {
  callsOf,
  countPerson,
  type FoundPerson,
  findPerson,
  type RecordedCallRow,
  readPeople,
  toRecordedCall,
} from './person.js';
import { eraseRecording } from './recordings.js';
import { type DataHandlingBy, DataHandlingRefusal, type RetentionReport } from './types.js';

export type RetentionPeriods = RetentionReport['periods'];

/** Where a person node keeps the operator's relation to them; the closed values are in knowledge/kinds.ts. */
export const RELATION_PROP = 'operator_relation';

/** The relation values that give a person nothing: an import made them, or nobody knows. */
const UNPRIVILEGED = new Set(['imported', 'unknown']);

const DAY_MS = 86_400_000;

const before = (now: Date, days: number): string => new Date(now.getTime() - days * DAY_MS).toISOString();

/** The people whose period has passed: no operator-set relation, and nothing heard of them since `cutoff`. */
async function idlePeople(
  scope: DataScope,
  cutoff: string,
): Promise<{ idle: FoundPerson[]; privileged: Set<string> } | undefined> {
  const { memory } = scope;
  if (!memory.features().erase || memory.forget === undefined) return undefined;
  const read = await readPeople(memory, scope.salt);
  if (read === undefined) return undefined;
  // A mail address has ids of its own, which the numbers of a card do not give.
  const people = read.people.map(({ node, contactIds, emails }) => ({
    node,
    contactIds,
    ids: [...contactIds, ...emails.flatMap((email) => addressIds(scope.salt, { email }))],
  }));
  const privileged = new Set<string>();
  for (const { node, ids } of people) {
    if (!UNPRIVILEGED.has(String(node.props[RELATION_PROP]))) for (const id of ids) privileged.add(id);
  }
  const working = await idsWithWork(scope.db, scope.salt, cutoff, scope.now().toISOString());
  /** Nothing heard of these ids since `cutoff`, nothing open with them, and no address of somebody who stays. */
  const quiet = async (ids: readonly string[]): Promise<boolean> => {
    if (ids.some((id) => privileged.has(id) || working.has(id))) return false;
    const last = await scope.db.get<{ at: string | null }>(
      `select max(at) as at from (
         select max(ended_at) as at from calls where contact_id in (select value from json_each(?))
         union all select max(created_at) from messages where contact_id in (select value from json_each(?))
         union all select max(created_at) from booking_requests where contact_id in (select value from json_each(?))
         union all select max(at) from message_record where contact_id in (select value from json_each(?)))`,
      Array.from({ length: 4 }, () => JSON.stringify(ids)),
    );
    return [last?.at ?? '', ...ids.map((id) => read.lastInteraction.get(id) ?? '')].every((at) => at < cutoff);
  };
  const idle: FoundPerson[] = [];
  for (const { node, contactIds, ids } of people) {
    if (!UNPRIVILEGED.has(String(node.props[RELATION_PROP]))) continue;
    if (node.created_at >= cutoff || !(await quiet(ids))) continue;
    const [first] = contactIds;
    if (first === undefined) {
      idle.push({ contactIds: [], nodeIds: [node.id], localNodeIds: scope.ownGraph ? [node.id] : [], organisers: [] });
      continue;
    }
    // Judged once more with everything that would go: linked accounts, and whoever shares the number.
    const found = await findPerson(scope.db, scope, { contact: first });
    if (await quiet(found.contactIds)) idle.push(found);
  }
  return { idle, privileged };
}

/** Runs the sweep, or with `dryRun` reports what it would delete and changes nothing. */
export async function sweep(
  scope: DataScope,
  periods: RetentionPeriods,
  meetingsKeepDays: number | null,
  opts: { dryRun: boolean },
  by: DataHandlingBy,
): Promise<RetentionReport> {
  const { db } = scope;
  const now = scope.now();
  const notes: string[] = [];
  const report: RetentionReport = {
    dryRun: opts.dryRun,
    periods,
    transcripts: { calls: 0, turns: 0, events: 0 },
    recordings: { due: 0, deleted: 0, held: 0 },
    contacts: { people: 0, calls: 0, messages: 0 },
    meetings: { keep_days: meetingsKeepDays, deleted: 0 },
    notes,
  };
  let unfinished = false;
  if (!opts.dryRun) {
    // Whatever the periods are: an erase that stopped half way still holds the person's addresses.
    try {
      await finishAsked(scope, by);
    } catch {
      unfinished = true;
      notes.push('An erase that was asked for could not be finished, so no contact expires. The next run tries again.');
    }
    const ranOut = await expireHeldReplies(db, now);
    if (ranOut.length > 0) notes.push(`${ranOut.length} reply(ies) that waited too long for a yes were dropped.`);
  }
  const meetingsBefore = meetingsKeepDays === null ? null : before(now, meetingsKeepDays);
  if (meetingsBefore !== null) report.meetings.deleted = await countPastMeetings(db, meetingsBefore);
  if (Object.values(periods).every((days) => days === null)) {
    notes.push(
      meetingsKeepDays === null
        ? 'No retention period is set, so everything is kept.'
        : 'Only past meetings have a retention period, so everything else is kept.',
    );
    if (report.meetings.deleted === 0) return report;
  }

  let people: FoundPerson[] = [];
  /** Contacts the operator gave a relation to: they never expire, and neither does which assistant they met. */
  let staying: Set<string> | undefined;
  if (periods.contacts_days !== null && !unfinished) {
    const idle = await idlePeople(scope, before(now, periods.contacts_days));
    if (idle === undefined) notes.push(`${scope.adapterId} cannot list and erase contacts, so none expire.`);
    else {
      people = idle.idle;
      staying = idle.privileged;
    }
  }
  const leaving = new Set<string>();
  for (const person of people) {
    const counts = await countPerson(db, scope.salt, person);
    report.contacts.people += 1;
    report.contacts.calls += counts.calls;
    report.contacts.messages += counts.messages;
    for (const call of await callsOf(db, person.contactIds)) leaving.add(call.id);
  }

  // A call of a person who is erased goes with them, so it is not counted twice.
  let transcripts: string[] = [];
  if (periods.transcripts_days !== null) {
    const rows = await db.all<{ id: string }>(
      `select id from calls c where ended_at < ? and (summary is not null
         or caller_number is not null or listed_name is not null
         or exists (select 1 from call_comparisons j where j.call_id = c.id)
         or exists (select 1 from call_notes n where n.call_id = c.id)
         or exists (select 1 from call_turns t where t.call_id = c.id)
         or exists (select 1 from call_events e where e.call_id = c.id))`,
      [before(now, periods.transcripts_days)],
    );
    transcripts = rows.map((row) => row.id).filter((id) => !leaving.has(id));
    const ids = JSON.stringify(transcripts);
    const count = async (table: 'call_turns' | 'call_events') =>
      Number(
        (
          await db.get<{ n: number }>(
            `select count(*) as n from ${table} where call_id in (select value from json_each(?))`,
            [ids],
          )
        )?.n ?? 0,
      );
    report.transcripts = {
      calls: transcripts.length,
      turns: await count('call_turns'),
      events: await count('call_events'),
    };
  }

  let recorded: ReturnType<typeof toRecordedCall>[] = [];
  if (periods.recordings_days !== null) {
    const rows = await db.all<RecordedCallRow>(
      `select id, channel_id, audio_recording_id, more_audio_recording_ids from calls
       where ended_at < ? and (audio_recording_id is not null or more_audio_recording_ids is not null)`,
      [before(now, periods.recordings_days)],
    );
    recorded = rows.map(toRecordedCall).filter((call) => !leaving.has(call.id));
    report.recordings.due = recorded.reduce((n, call) => n + call.recordingIds.length, 0);
  }
  if (opts.dryRun) return report;

  for (const person of people) await eraseFound(scope, person, by);

  for (const call of recorded) {
    const held: string[] = [];
    for (const id of call.recordingIds) {
      let outcome: 'deleted' | 'held' = 'held';
      try {
        outcome = await eraseRecording(scope, call, id);
      } catch (error) {
        // The carrier cannot be reached now: the id stays and the next sweep tries again.
        if (!(error instanceof DataHandlingRefusal)) throw error;
      }
      report.recordings[outcome]++;
      if (outcome === 'held') held.push(id);
    }
    // The ids of recordings the provider still holds stay, or nobody could find them again.
    await db.run('update calls set audio_recording_id = ?, more_audio_recording_ids = ? where id = ?', [
      held[0] ?? null,
      held.length > 1 ? JSON.stringify(held.slice(1)) : null,
      call.id,
    ]);
  }
  if (periods.recordings_days !== null) {
    // The sound of a call Cardea stopped in the middle of, before the call was written down.
    const rows = await db.all<RecordedCallRow>(
      `select id, channel_id, audio_recording_id, more_audio_recording_ids from calls
       where audio_recording_id is not null or more_audio_recording_ids is not null`,
    );
    const known = new Set(rows.flatMap((row) => toRecordedCall(row).recordingIds));
    const cutoff = now.getTime() - periods.recordings_days * DAY_MS;
    report.recordings.deleted += new LocalRecordings(scope.dir).deleteStrays(cutoff, known);
  }
  if (report.recordings.held > 0) {
    notes.push('Some recordings past their period are still held by the provider; their ids stay with the calls.');
  }

  // Not while a call is being handed to the memory's search: it would be put back after this.
  await inTurn(indexLine(scope.receptionistId), async () => {
    for (const callId of transcripts) await scope.memory.removeConversation?.(callId);
    await db.transaction(async (tx) => {
      const ids = JSON.stringify(transcripts);
      await tx.run('delete from call_comparisons where call_id in (select value from json_each(?))', [ids]);
      await tx.run('delete from call_action_items where call_id in (select value from json_each(?))', [ids]);
      await tx.run('delete from call_notes where call_id in (select value from json_each(?))', [ids]);
      await tx.run('delete from call_turns where call_id in (select value from json_each(?))', [ids]);
      await tx.run('delete from call_events where call_id in (select value from json_each(?))', [ids]);
      await tx.run('delete from conversation_vectors where call_id in (select value from json_each(?))', [ids]);
      await tx.run(
        // Who rang goes with what they said (D157); that a number was withheld, and the line, name nobody.
        `update calls set summary = null, caller_number = null, listed_name = null
           where id in (select value from json_each(?))`,
        [ids],
      );
      if (periods.transcripts_days !== null) {
        // The operator's own notes on the call screen (s24-own-notes) follow the transcript: those of a swept
        // call's meeting, and any older than the period, also of a meeting no call was saved for.
        await tx.run(
          `delete from screen_notes where created_at < ?
             or meeting_id in (select meeting_id from calls where id in (select value from json_each(?)))`,
          [before(now, periods.transcripts_days), ids],
        );
        // The words captured from this computer are a transcript as well, whether or not a call was saved of them.
        await tx.run('delete from meeting_capture_segments where at < ?', [before(now, periods.transcripts_days)]);
        // That something was said stays, with its day and channel; what was said goes (s46-record).
        await tx.run('update message_record set words = null where words is not null and at < ?', [
          before(now, periods.transcripts_days),
        ]);
      }
      if (transcripts.length > 0) {
        await tx.run('delete from memory_conversations where conversation_id in (select value from json_each(?))', [
          ids,
        ]);
        await tx.run('delete from memory_conversations_fts where conversation_id in (select value from json_each(?))', [
          ids,
        ]);
        await tx.run("insert into memory_conversations_fts(memory_conversations_fts) values('optimize')");
      }
      if (periods.contacts_days !== null && staying !== undefined) {
        // Which greeting and which assistant a caller had last (PANT-3657), also for a caller nobody kept a card of.
        for (const table of ['greeting_picks', 'assistant_picks'])
          await tx.run(
            `delete from ${table} where picked_at < ? and contact_id not in (select value from json_each(?))`,
            [Date.parse(before(now, periods.contacts_days)), JSON.stringify([...staying])],
          );
      }
      if (meetingsBefore !== null) await purgePastMeetings(tx, meetingsBefore);
      await writeAudit(tx, {
        kind: RETENTION_SWEPT,
        receptionistId: scope.receptionistId,
        at: now.toISOString(),
        ...by,
        counts: {
          calls: report.transcripts.calls,
          turns: report.transcripts.turns,
          events: report.transcripts.events,
          recordings_deleted: report.recordings.deleted,
          recordings_held: report.recordings.held,
          people: report.contacts.people,
          meetings: report.meetings.deleted,
        },
      });
    });
  });
  // Past meetings and deleted transcript turns took review rows with them; their proposals follow.
  await forgetGoneMeetingPeople(db as typeof db & { installMemory?: Store }, scope.receptionistId, scope.salt);
  await scrubIndex(db);
  if (!(await clearWriteAheadLog(db))) notes.push(NOTES.busy);
  return report;
}
