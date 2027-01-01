// The words of a joined meeting, written while it runs (PANT-4247, s42-nothing-lost). The transcript itself is kept
// in memory (recording/control.ts) and stored with the call when the conversation ends, as every call's is; this is
// the copy on disk a killed service leaves behind, which the next start turns into the call (unfinished.ts).
//
// Rules.
// - Nothing here is awaited by a turn: a line goes into a queue, and one short write takes whatever waits a moment
//   later. A write that fails is tried again and never reaches the conversation.
// - Only what the transcript keeps is queued, so nothing said after "stop recording" is. The stop itself is written
//   at once, with the meeting's row, and holds for every later conversation of the same meeting.
// - `recordCall` deletes these rows in the transaction that stores the call: a word is never in both.
import type { StoredTurn } from '../calls/records.js';
import type { RecordingSink } from '../recording/control.js';
import type { Store } from '../store/sqlite.js';
import type { Quiet } from './behaviour/behaviour.js';
import type { CommandSource } from './behaviour/commands.js';

/** How long a line may wait for the ones after it: the most a killed service loses. */
export const LIVE_WRITE_MS = 500;
/** How long after a write that failed the next one is tried. */
const RETRY_MS = 5_000;

/** Who asked that nothing more is kept. A caller's word is final; the operator may start again. */
export type Silenced = 'caller' | 'operator';

/** What the meeting is there for: an interview is never written here, and never joined again. */
export type RunPurpose = 'conversation' | 'notes' | 'interview';

export interface LiveFacts {
  contactId: string;
  channelId: string;
  runtimeId: string;
  modelId: string;
  rulesHash: string;
}

export interface LiveTranscript extends RecordingSink {
  /** What the call record needs besides the words; known a moment after the conversation opened. */
  described(sessionId: string, facts: LiveFacts): void;
  /** The conversation is about to be stored as a call: what still waits is written before that, and no more after. */
  closing(sessionId: string): void;
  /** The connection dropped: the next conversation goes on with the call of the one before. */
  dropped(): void;
  /** The call this conversation goes on with; undefined for one that is a call of its own. */
  continues(sessionId: string): string | undefined;
  /** Who said "stop recording" in this meeting; the next conversation begins stopped. */
  silenced(): Silenced | undefined;
  /** The meeting is over: no write is tried any more. */
  close(): void;
}

export interface LiveTranscriptDeps {
  store: Pick<Store, 'transaction'>;
  meetingId: string;
  clock: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  /** False for a setup interview: its answers are kept in its own draft and nowhere else. */
  keep: boolean;
  /** After a restart: the call the first conversation goes on with. */
  continues?: string;
  silenced?: Silenced;
  now?(): number;
  warn?(error: unknown, message: string): void;
}

interface Session {
  openedAt: number;
  facts?: LiveFacts;
  continues?: string;
  written: boolean;
  closing: boolean;
}

type Entry =
  | { sessionId: string; turn: StoredTurn }
  | { sessionId: string; stoppedAt: number; by: Silenced }
  | { sessionId: string; resumed: true };

export function createLiveTranscript(deps: LiveTranscriptDeps): LiveTranscript {
  const { store, meetingId, clock } = deps;
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, Session>();
  let waiting: Entry[] = [];
  let timer: unknown;
  let over = false;
  let silenced = deps.silenced;
  /** The call that is being held, and whether the next conversation goes on with it. */
  let call = deps.continues;
  let goesOn = deps.continues !== undefined;

  const cancel = () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };
  const arm = (ms = LIVE_WRITE_MS) => {
    if (over || !deps.keep || timer !== undefined) return;
    timer = clock.setTimeout(() => {
      timer = undefined;
      write();
    }, ms);
  };

  async function writeBatch(tx: Store, batch: readonly Entry[], opened: readonly [string, Session][]): Promise<void> {
    for (const [id, { facts, openedAt, continues }] of opened) {
      if (facts === undefined) continue;
      await tx.run(
        `insert into meeting_live (call_id, meeting_id, contact_id, started_at, channel_id, runtime_id, model_id,
           rules_hash, continues) values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (call_id) do nothing`,
        [
          id,
          meetingId,
          facts.contactId,
          new Date(openedAt).toISOString(),
          facts.channelId,
          facts.runtimeId,
          facts.modelId,
          facts.rulesHash,
          continues ?? null,
        ],
      );
    }
    for (const entry of batch) {
      if ('turn' in entry) {
        const { idx, role, text, speaker, atMs } = entry.turn;
        // Only while its conversation is not stored yet: `recordCall` took the row away with it.
        await tx.run(
          `insert into meeting_live_lines (call_id, idx, role, text, speaker, at_ms)
             select call_id, ?, ?, ?, ?, ? from meeting_live where call_id = ? on conflict (call_id, idx) do nothing`,
          [idx, role, text, speaker ?? null, atMs ?? 0, entry.sessionId],
        );
        continue;
      }
      const stop = 'resumed' in entry ? undefined : entry;
      await tx.run('update meeting_live set stopped_at_turn = ? where call_id = ?', [
        stop?.stoppedAt ?? null,
        entry.sessionId,
      ]);
      await tx.run('update meeting_runs set silenced = ?, updated_at = ? where meeting_id = ?', [
        stop?.by ?? null,
        new Date(now()).toISOString(),
        meetingId,
      ]);
    }
  }

  /** Asked for now, so it stands in the file's queue before whatever is asked for next. */
  function write(): void {
    cancel();
    if (over || !deps.keep) return;
    let batch: Entry[] = [];
    let opened: [string, Session][] = [];
    void store
      .transaction(async (tx) => {
        batch = waiting.filter((entry) => sessions.get(entry.sessionId)?.facts !== undefined);
        waiting = waiting.filter((entry) => !batch.includes(entry));
        opened = [...sessions].filter(([, session]) => session.facts !== undefined && !session.written);
        await writeBatch(tx, batch, opened);
      })
      .then(() => {
        for (const [, session] of opened) session.written = true;
      })
      .catch((error: unknown) => {
        // A conversation that was stored meanwhile has its words in its call.
        waiting = [...batch.filter((entry) => sessions.get(entry.sessionId)?.closing === false), ...waiting];
        if (waiting.length > 0) arm(RETRY_MS);
        if (!over) deps.warn?.(error, 'the words of a running meeting could not be written yet; it is tried again');
      });
  }

  const open = (sessionId: string) => {
    const session = sessions.get(sessionId);
    return session === undefined || session.closing ? undefined : session;
  };

  return {
    opened(sessionId, openedAt) {
      const continues = goesOn ? call : undefined;
      goesOn = false;
      call = continues ?? sessionId;
      sessions.set(sessionId, {
        openedAt,
        ...(continues === undefined ? {} : { continues }),
        written: false,
        closing: false,
      });
    },
    described(sessionId, facts) {
      const session = open(sessionId);
      if (session === undefined) return;
      session.facts = facts;
      arm();
    },
    turn(sessionId, turn) {
      if (!deps.keep || open(sessionId) === undefined) return;
      waiting.push({ sessionId, turn });
      arm();
    },
    stopped(sessionId, stoppedAt, by) {
      silenced = by;
      if (!deps.keep || open(sessionId) === undefined) return;
      waiting.push({ sessionId, stoppedAt, by });
      write();
    },
    resumed(sessionId) {
      silenced = undefined;
      if (!deps.keep || open(sessionId) === undefined) return;
      waiting.push({ sessionId, resumed: true });
      write();
    },
    closing(sessionId) {
      const session = open(sessionId);
      if (session === undefined) return;
      if (waiting.some((entry) => entry.sessionId === sessionId)) write();
      session.closing = true;
    },
    dropped() {
      goesOn = call !== undefined;
    },
    continues: (sessionId) => sessions.get(sessionId)?.continues,
    silenced: () => silenced,
    close() {
      over = true;
      cancel();
    },
  };
}

/** Writes that this service is in a meeting, or walks into it; a later start of the same meeting keeps its count. */
export async function beginRun(
  db: Store,
  run: { meetingId: string; purpose: RunPurpose; listened?: boolean; at: string },
): Promise<void> {
  await db.run(
    `insert into meeting_runs (meeting_id, purpose, listened, updated_at) values (?, ?, ?, ?)
       on conflict (meeting_id) do update set purpose = excluded.purpose, leaving = null,
         listened = max(listened, excluded.listened), updated_at = excluded.updated_at`,
    [run.meetingId, run.purpose, Number(run.listened === true), run.at],
  );
}

/** It was told to only listen while the meeting runs (PANT-4301): it stays by those rules, also after a restart. */
export async function noteRunListened(db: Store, meetingId: string, at: string): Promise<void> {
  await db.run('update meeting_runs set listened = 1, updated_at = ? where meeting_id = ?', [at, meetingId]);
}

/** A row of `meeting_runs`, as far as it says whether it was told to be quiet (PANT-4524). */
export interface QuietRow {
  quiet: 'rest' | 'now' | null;
  quiet_until: string | null;
  quiet_by: CommandSource | null;
}

/** A voice in the room lifted the quiet: when, and how sure it was that this was the operator. */
export interface QuietLifted {
  at: string;
  sign: 'confirmed' | 'likely';
}

/** For how long it is quiet; one that is over is none. */
export function quietOf(row: QuietRow | undefined, now: number): Quiet | undefined {
  const by = row?.quiet_by ?? 'page';
  if (row?.quiet === 'rest') return { kind: 'rest', by };
  const until = Date.parse(row?.quiet_until ?? '');
  return row?.quiet === 'now' && until > now ? { kind: 'now', until, by } : undefined;
}

/** It was told to be quiet, or that was lifted (undefined): known also after a restart. Whether that was a change. */
export async function noteRunQuiet(
  db: Store,
  meetingId: string,
  quiet: Quiet | undefined,
  at: number,
  lifted?: QuietLifted['sign'],
): Promise<boolean> {
  const stamp = new Date(at).toISOString();
  const { changes } =
    quiet === undefined
      ? await db.run(
          `update meeting_runs set quiet = null, quiet_until = null, quiet_by = null, updated_at = ?1,
               lifted_at = case when ?2 is null then null else ?1 end, lifted_sign = ?2
             where meeting_id = ?3 and (quiet = 'rest' or quiet_until > ?1)`,
          [stamp, lifted ?? null, meetingId],
        )
      : await db.run(
          `update meeting_runs set quiet = ?1, quiet_until = ?2, quiet_by = ?3, updated_at = ?4, lifted_at = null,
               lifted_sign = null
             where meeting_id = ?5 and (quiet is not ?1 or quiet_until is not ?2 or quiet_by is not ?3)`,
          [quiet.kind, quiet.kind === 'now' ? new Date(quiet.until).toISOString() : null, quiet.by, stamp, meetingId],
        );
  return changes > 0;
}

/** For how long it is quiet in this meeting now, and the last time a voice lifted that. */
export async function runQuiet(
  db: Pick<Store, 'get'>,
  meetingId: string,
  now: number,
): Promise<{ quiet?: Quiet; lifted?: QuietLifted }> {
  const row = await db.get<QuietRow & { lifted_at: string | null; lifted_sign: QuietLifted['sign'] | null }>(
    'select quiet, quiet_until, quiet_by, lifted_at, lifted_sign from meeting_runs where meeting_id = ?',
    [meetingId],
  );
  const quiet = quietOf(row, now);
  return {
    ...(quiet === undefined ? {} : { quiet }),
    ...(row?.lifted_at && row.lifted_sign ? { lifted: { at: row.lifted_at, sign: row.lifted_sign } } : {}),
  };
}

/** Somebody who may not tell it to be quiet was told so: once in a meeting. */
export async function noteRunSentOn(db: Store, meetingId: string, at: string): Promise<void> {
  await db.run('update meeting_runs set sent_on = 1, updated_at = ? where meeting_id = ?', [at, meetingId]);
}

/** The people there were told that the sound is recorded (PANT-4311): known also after a restart. */
export async function noteRunToldSound(db: Store, meetingId: string, at: string): Promise<void> {
  await db.run('update meeting_runs set told_sound = 1, updated_at = ? where meeting_id = ?', [at, meetingId]);
}

/** Writes why it is leaving, before it has left; null once it is in again. */
export async function noteRunLeaving(db: Store, meetingId: string, reason: string | null, at: string): Promise<void> {
  await db.run('update meeting_runs set leaving = ?, updated_at = ? where meeting_id = ?', [reason, at, meetingId]);
}

/** The meeting is over and stored: nothing is left to pick up. */
export async function endRun(db: Store, meetingId: string): Promise<void> {
  await db.run('delete from meeting_runs where meeting_id = ?', [meetingId]);
}
