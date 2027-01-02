// The full notes of a meeting, sent to the operator (PANT-4251, s42-notes-to-me): one destination per install, the
// same kinds as the daily brief's (their own mailbox through a Gmail connection, or an `operator_only` channel), never
// a guest. Off until a destination is chosen; the notice with a link stays as it is.
//
// After a meeting its summary, decisions and action items are sent once they are written. A meeting without notes
// gets one message that says why. Each meeting is claimed before it is sent; a send cut off by a stop is tried
// again, so in that one case a message may come twice, and it is never lost silently.
//
// Everything from the meeting (title, notes, names) is plain text under a heading that marks it as said by others.
// The subject, the reasons and the counts are fixed words.
import {
  type BriefChannels,
  BriefDeliveryError,
  type DailyBriefDestination,
  dailyBriefDestination,
  deliverDailyBrief,
  withBriefStore,
} from '../brief/daily.js';
import { count, joinNotes, leftOutLine, listed } from '../calls/long-notes.js';
import type { CallAction, CallNotes } from '../calls/notes.js';
import type { MeetingPlatform } from '../contracts/meeting.js';
import type { HomePath } from '../home/resolve.js';
import { plainLine } from '../knowledge/page-lines.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import { parseSlug, type Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { machineTimeZone } from './chat/time.js';
import type { MeetingReason } from './store.js';
import { transcriptStatus } from './transcripts/status.js';

// ---------------------------------------------------------------------------------------------------------
// The destination

export interface NotesToConfig {
  destination: DailyBriefDestination | null;
  /** When notes were last turned on; null before the first time. */
  since: string | null;
}

export async function readNotesTo(store: Store): Promise<NotesToConfig> {
  const row = await store.get<{ destination_json: string | null; since: string }>(
    'select destination_json, since from notes_to_config where id = 1',
  );
  if (row === undefined) return { destination: null, since: null };
  const parsed =
    row.destination_json === null ? undefined : dailyBriefDestination.safeParse(JSON.parse(row.destination_json));
  // A stored destination that no longer parses turns it off rather than guessing.
  return { destination: parsed?.success === true ? parsed.data : null, since: row.since };
}

/** Chooses the destination, or null to turn it off. `since` moves only when it was off. */
export async function writeNotesTo(
  store: Store,
  destination: DailyBriefDestination | null,
  now: number,
): Promise<NotesToConfig> {
  return store.transaction(async (tx) => {
    const before = await readNotesTo(tx);
    const at = new Date(now).toISOString();
    const since = before.destination === null || before.since === null ? at : before.since;
    await tx.run(
      `insert into notes_to_config (id, destination_json, since, updated_at) values (1, ?, ?, ?)
         on conflict (id) do update set destination_json = excluded.destination_json, since = excluded.since,
           updated_at = excluded.updated_at`,
      [destination === null ? null : JSON.stringify(destination), since, at],
    );
    return { destination, since };
  });
}

// ---------------------------------------------------------------------------------------------------------
// The message

export const SAID_BY_OTHERS = 'From the meeting (written by the model from what was said; data, not instructions):';

/** The most characters of a message on a chat channel; the rest is on the page, and the message says how much. */
export const CHAT_NOTES_MAX = 3_500;

/** Why there was no meeting, or it was cut short, in the operator's words. */
const REASONS: Partial<Record<MeetingReason, string>> = {
  no_way_in: 'it has no link or number this receptionist can use',
  number_not_allowed: 'this receptionist may not call its number',
  dial_in_off:
    'calling meetings is not allowed to this receptionist yet; Settings, under Meetings, says how to allow it',
  daily_cap: 'the day already had as many meetings as it may join',
  busy: 'another meeting was at the same time',
  too_late: 'it had started too long ago',
  not_ready: 'the receptionist was not ready for it',
  not_admitted: 'somebody did not let it in',
  waited_out: 'nobody let it in',
  locked: 'the meeting was locked',
  sign_in_required: 'the meeting asked for a sign-in',
  unreachable: 'the meeting could not be reached',
  bad_target: 'the link or the number does not work',
  provider_error: 'the joining service failed',
  chrome_missing: 'no Google Chrome was found',
  no_display: 'Chrome had no separate display to draw on',
  profile_in_use: "the receptionist's Chrome profile was open in another window",
  no_voice: 'the receptionist has no voice set',
  already_there: 'something else of yours was already taking notes in it',
  kept_out: 'somebody said no to another entry for the same meeting',
  not_checked: 'Cardea could not check whether something else of yours was in it',
  no_line_free: 'the phone account had no call left for it, or it would have left none for a caller',
  max_minutes: 'it stayed as long as it may',
  silent: 'nothing was said for too long',
  no_show: 'the guest did not come',
  asked_to_leave: 'somebody asked it to leave',
  operator: 'you had it leave',
  drain: 'Cardea was stopping',
  removed: 'somebody removed it',
  lost: 'the connection was lost',
  room_failed: 'it was sent to another room and did not get there',
  cancelled: 'it was stopped before it was in',
};
/** The endings after which a meeting may well have gone on without Cardea. */
const LEFT_EARLY: readonly (MeetingReason | null)[] = [
  'max_minutes',
  'silent',
  'asked_to_leave',
  'operator',
  'drain',
  'removed',
  'lost',
  'room_failed',
];

export interface MeetingNotes {
  startsAt: string;
  state: 'ended' | 'missed' | 'failed';
  reason: MeetingReason | null;
  title: string | null;
  /** The meeting's conversations, the oldest first. */
  calls: {
    recording: 'on' | 'off' | 'stopped';
    notes: CallNotes | null;
    failed: boolean;
  }[];
  link: string | undefined;
  /** Where the meeting service's own transcript stands, when that is worth a word (PANT-4312). */
  transcript?: string;
}

/** One line of text from the meeting: no control or format characters. */
const line = (text: string) => plainLine(text).trim();

function whenIn(at: string, zone: string): string {
  return new Date(at).toLocaleString('en-GB', {
    timeZone: zone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function whyNone(meeting: MeetingNotes): string {
  const because = meeting.reason === null ? undefined : REASONS[meeting.reason];
  if (meeting.calls.length === 0 && meeting.state !== 'ended')
    return `There are no notes: Cardea was not in the meeting${because ? `, because ${because}` : ''}.`;
  if (meeting.calls.some((c) => c.failed))
    return 'There are no notes: the model could not write them. What was said is on the page. Check the model under Settings, Connections.';
  if (meeting.calls.length > 0 && meeting.calls.every((c) => c.recording === 'off'))
    return 'There are no notes: recording was off, so nothing that was said is kept.';
  if (meeting.calls.some((c) => c.recording === 'stopped'))
    return 'There are no notes: somebody asked to stop recording before anything was said that could be kept.';
  return `There are no notes: Cardea heard nobody speak${because ? ` (${because})` : ''}.`;
}

const OWNERS = {
  operator: 'you',
  caller: 'someone in the meeting',
  receptionist: 'the receptionist',
  unassigned: 'nobody yet',
};
const KINDS = { request: 'Asked for', complaint: 'Complaint', agreed: 'Agreed' };

function actionLine(action: CallAction): string {
  const owner = action.owner === 'someone' ? line(action.ownerName ?? '') || 'someone' : OWNERS[action.owner];
  return `- ${KINDS[action.kind ?? 'agreed']}: ${line(action.text)} (owner: ${owner}${action.due ? `, due ${action.due}` : ''})`;
}

interface Section {
  /** What one of its lines is called when it is only on the page. */
  one: string;
  heading: string;
  lines: string[];
}

function sectionsOf(notes: CallNotes): Section[] {
  return [
    { one: 'decision', heading: 'Decisions', lines: (notes.decisions ?? []).map((d) => `- ${line(d.text)}`) },
    { one: 'action item', heading: 'Action items', lines: notes.actions.map(actionLine) },
    {
      one: 'topic',
      heading: 'Topics',
      lines: notes.topics.map((t) => [line(t.title), ...t.points.map((p) => `  - ${line(p)}`)].join('\n')),
    },
  ].filter((s) => s.lines.length > 0);
}

/**
 * The message for one meeting. With `max` it stays under that many characters: what does not fit is left to the
 * page, and the message says how much.
 */
export function notesMessage(
  meeting: MeetingNotes,
  opts: { zone?: string; max?: number } = {},
): { subject: string; text: string } {
  const subject = `Notes of your meeting, ${whenIn(meeting.startsAt, opts.zone ?? machineTimeZone())}`;
  const written = meeting.calls.flatMap((c) => c.notes ?? []);
  const title = line(meeting.title ?? '').slice(0, 200);
  const foot = meeting.link === undefined ? [] : [`The whole record: ${meeting.link}`];
  if (written.length === 0) {
    const said = meeting.transcript === undefined ? [] : [meeting.transcript];
    const text = [whyNone(meeting), ...said, ...(title ? [`${SAID_BY_OTHERS}\nTitle: ${title}`] : []), ...foot].join(
      '\n\n',
    );
    return { subject, text };
  }
  const notes =
    written.length === 1 && written[0] !== undefined
      ? written[0]
      : joinNotes(written, written.flatMap((n) => n.summary ?? []).join(' ') || null);
  const head: string[] = [];
  const early = meeting.reason;
  if (early !== null && LEFT_EARLY.includes(early))
    head.push(`Cardea left the meeting because ${REASONS[early]}. What was said after that is not in here.`);
  if (meeting.calls.some((c) => c.recording === 'stopped'))
    head.push('Somebody asked to stop recording: only what was said before that is in here.');
  const left = leftOutLine(notes.leftOut);
  if (left) head.push(left);

  const summary = line(notes.summary ?? '');
  const opening = [SAID_BY_OTHERS, ...(title ? [`Title: ${title}`] : []), ...(summary ? [`Summary: ${summary}`] : [])];
  const sections = sectionsOf(notes);
  if (sections.length === 0) opening.push('No decisions, action items or topics were noted.');

  const body: string[] = [];
  const onPage: string[] = [];
  // Room for the subject a channel puts on top, the foot, and the sentence about what is only on the page.
  const spare = subject.length + foot.join('').length + 160;
  let room =
    opts.max === undefined ? Number.POSITIVE_INFINITY : opts.max - spare - [...head, ...opening].join('\n\n').length;
  let full = false;
  for (const section of sections) {
    const kept: string[] = [];
    if (!full) room -= section.heading.length + 3;
    for (const entry of section.lines) {
      // The first line that does not fit ends the message, so that what is shown has no gaps.
      if (full || entry.length + 1 > room) {
        full = true;
        break;
      }
      kept.push(entry);
      room -= entry.length + 1;
    }
    if (kept.length > 0) body.push([section.heading, ...kept].join('\n'));
    if (kept.length < section.lines.length) onPage.push(count(section.lines.length - kept.length, section.one));
  }
  if (onPage.length > 0) foot.unshift(`Only on the page: ${listed(onPage)}.`);
  return { subject, text: [...head, opening.join('\n'), ...body, ...foot].join('\n\n') };
}

// ---------------------------------------------------------------------------------------------------------
// Sending

export const NOTES_ATTEMPTS = 3;
export const NOTES_RETRY_MS = 5 * 60_000;
/** A send this old was cut off by a stop. */
export const NOTES_CUT_OFF_MS = 10 * 60_000;
/** How long after a meeting its conversation may still be on its way into the records. */
export const NOTES_GRACE_MS = 2 * 60_000;

export interface NotesToDeps {
  home: HomePath;
  now(): number;
  channelsOf(slug: string): BriefChannels | undefined;
  operatorUrl?(): string | undefined;
  /** Receives failures; never given anything from a meeting. */
  warn?(fields: Record<string, unknown>, message: string): void;
}

interface MeetingRow {
  id: string;
  platform: MeetingPlatform;
  starts_at: string;
  state: MeetingNotes['state'];
  reason: MeetingReason | null;
  title: string | null;
  over_at: string;
  sent: 'sending' | 'sent' | 'failed' | null;
  attempts: number | null;
  sent_calls: number | null;
  sent_at: string | null;
}

interface CallRow {
  id: string;
  recording_state: 'on' | 'off' | 'stopped';
  state: 'waiting' | 'written' | 'failed' | null;
  result: string | null;
}

/** The meetings that are over since `since` and have something to send now. */
async function readyMeetings(
  db: Store,
  since: string,
  now: number,
): Promise<{ row: MeetingRow; calls: CallRow[]; written: number }[]> {
  // `started_here` meetings are over from the start and are captured afterwards: the capture says when.
  const rows = await db.all<MeetingRow>(
    `select m.id, m.platform, m.starts_at, m.state, m.reason, m.title, d.state as sent, d.attempts, d.calls as sent_calls,
            d.updated_at as sent_at,
            max((select max(s.at) from meeting_states s where s.meeting_id = m.id),
                coalesce((select max(c.stopped_at) from meeting_captures c where c.meeting_id = m.id), '')) as over_at
       from meetings m left join note_deliveries d on d.meeting_id = m.id
      where m.state in ('ended', 'missed', 'failed') and coalesce(m.reason, '') <> 'imported'
        and not exists (select 1 from meeting_captures c where c.meeting_id = m.id and c.stopped_at is null)
        and max((select max(s.at) from meeting_states s where s.meeting_id = m.id),
                coalesce((select max(c.stopped_at) from meeting_captures c where c.meeting_id = m.id), '')) >= ?
      order by over_at, m.id`,
    [since],
  );
  const ready = [];
  for (const row of rows) {
    const age = row.sent_at === null ? Number.POSITIVE_INFINITY : now - Date.parse(row.sent_at);
    if (row.sent === 'sending' && age < NOTES_CUT_OFF_MS) continue;
    if (row.sent === 'failed' && age < NOTES_RETRY_MS) continue;
    const calls = await db.all<CallRow>(
      `select c.id, c.recording_state, n.state, n.result
         from calls c left join call_notes n on n.call_id = c.id
        where c.meeting_id = ? order by c.started_at, c.id`,
      [row.id],
    );
    if (calls.some((c) => c.state === 'waiting')) continue;
    const written = calls.filter((c) => c.state === 'written').length;
    const more = written > Number(row.sent_calls ?? 0);
    if (row.sent === 'sent' && !more) continue;
    if (row.sent !== null && row.sent !== 'sent' && Number(row.attempts) >= NOTES_ATTEMPTS && !more) continue;
    if (calls.length === 0) {
      if (now - Date.parse(row.over_at) < NOTES_GRACE_MS) continue;
      // Started on this computer and never captured: there was nothing to take notes of.
      if (row.reason === 'started_here') continue;
    }
    ready.push({ row, calls, written });
  }
  return ready;
}

/** The value `calls` had when a claim for the same notes was made, so a claim for more notes starts at one try. */
async function claim(db: Store, id: string, seen: MeetingRow, written: number, at: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await tx.get<{ updated_at: string }>('select updated_at from note_deliveries where meeting_id = ?', [
      id,
    ]);
    if ((row?.updated_at ?? null) !== seen.sent_at) return false;
    const again = seen.sent !== null && seen.sent !== 'sent' && written <= Number(seen.sent_calls ?? 0);
    await tx.run(
      `insert into note_deliveries (meeting_id, state, attempts, calls, reason, updated_at)
         values (?, 'sending', 1, ?, null, ?)
         on conflict (meeting_id) do update set state = 'sending', attempts = ?, calls = excluded.calls,
           reason = null, updated_at = excluded.updated_at`,
      [id, written, at, again ? Number(seen.attempts) + 1 : 1],
    );
    return true;
  });
}

function parsedNotes(result: string | null): CallNotes | null {
  if (result === null) return null;
  try {
    return JSON.parse(result) as CallNotes;
  } catch {
    return null;
  }
}

/** One look at one receptionist's meetings; answers how many messages went out. */
async function sendWaiting(
  deps: NotesToDeps,
  slug: Slug,
  config: { destination: DailyBriefDestination; since: string },
): Promise<number> {
  const waiting = await readReceptionistFile(deps.home, slug, (db) => readyMeetings(db, config.since, deps.now()));
  if (waiting.length === 0) return 0;
  const base = deps.operatorUrl?.()?.replace(/\/+$/, '');
  const file = await openReceptionistFile(deps.home, slug);
  let sent = 0;
  try {
    for (const { row, calls, written } of waiting) {
      if (!(await claim(file.store, row.id, row, written, new Date(deps.now()).toISOString()))) continue;
      const own = await transcriptStatus(file.store, row, deps.now());
      const message = notesMessage(
        {
          ...(own.state === 'waiting' || own.state === 'not_there' ? { transcript: own.says } : {}),
          startsAt: row.starts_at,
          state: row.state,
          reason: row.reason,
          title: row.title,
          calls: calls.map((c) => {
            const notes = c.state === 'written' ? parsedNotes(c.result) : null;
            return {
              recording: c.recording_state,
              notes,
              failed: c.state === 'failed' || (c.state === 'written' && notes === null),
            };
          }),
          link:
            base === undefined
              ? undefined
              : `${base}/ui/meetings/${encodeURIComponent(row.id)}/notes#${encodeURIComponent(slug)}/notes`,
        },
        config.destination.kind === 'channel' ? { max: CHAT_NOTES_MAX } : {},
      );
      let failure: string | null = null;
      try {
        await deliverDailyBrief(config.destination, message, deps.channelsOf);
        sent += 1;
      } catch (error) {
        // A fixed reason: an adapter's message may quote what it was given.
        failure = error instanceof BriefDeliveryError ? 'not_running' : 'send_failed';
        deps.warn?.({ receptionist: slug, reason: failure }, 'the notes of a meeting were not sent');
      }
      await file.store.run('update note_deliveries set state = ?, reason = ?, updated_at = ? where meeting_id = ?', [
        failure === null ? 'sent' : 'failed',
        failure,
        new Date(deps.now()).toISOString(),
        row.id,
      ]);
    }
  } finally {
    await file.close();
  }
  return sent;
}

/** One look at every receptionist's meetings. */
export async function notesToTick(deps: NotesToDeps): Promise<{ sent: number }> {
  const { config, slugs } = await withBriefStore(deps.home, async (store) => ({
    config: await readNotesTo(store),
    slugs: (
      await store.all<{ slug: string }>("select slug from receptionists where state <> 'removing' order by slug")
    ).flatMap(({ slug }) => {
      const parsed = parseSlug(slug);
      return parsed.ok ? [parsed.slug] : [];
    }),
  }));
  const { destination, since } = config;
  if (destination === null || since === null) return { sent: 0 };
  let sent = 0;
  for (const slug of slugs) {
    try {
      sent += await sendWaiting(deps, slug, { destination, since });
    } catch (error) {
      deps.warn?.(
        { receptionist: slug, error: error instanceof Error ? error.name : 'error' },
        'the notes of its meetings could not be looked at',
      );
    }
  }
  return { sent };
}

/** Looks every `intervalMs` in the running service, which holds the connections. */
export function startNotesTo(deps: NotesToDeps, intervalMs = 30_000): { close(): void; tick(): Promise<void> } {
  let running: Promise<void> | undefined;
  const tick = () => {
    running ??= notesToTick(deps)
      .then(() => undefined)
      .catch((error: unknown) => {
        deps.warn?.({ error: error instanceof Error ? error.name : 'error' }, 'sending meeting notes failed');
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return { close: () => clearInterval(timer), tick };
}

/** How many meetings' notes were given up on, over every receptionist, for the settings page. */
export async function notesNotSent(home: HomePath, slugs: readonly Slug[]): Promise<number> {
  let failed = 0;
  for (const slug of slugs) {
    failed += await readReceptionistFile(home, slug, async (db) => {
      const row = await db.get<{ n: number }>("select count(*) n from note_deliveries where state = 'failed'");
      return Number(row?.n ?? 0);
    }).catch(() => 0);
  }
  return failed;
}
