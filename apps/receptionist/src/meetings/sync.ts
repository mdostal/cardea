// From the calendar to the store (j3-invite-auto-join, meetings plan 4.5, 4.7). One read takes the whole
// window, keeps the invitations, parses each and lets the join policy decide, and writes the result by
// uid and original start. What is not an invitation to this receptionist is dropped before anything is
// stored, logged or published.
//
// - A meeting that is gone from a complete read is cancelled; from an incomplete one nothing follows.
// - A read that fails changes no meeting. The next ones wait longer and longer, up to a cap.
// - Title, description, location and addresses are text from outside: the parser turns them into a way
//   in, the title and the organiser are stored as they are, and nothing of them goes anywhere else, except
//   that the opening of that one meeting may say its title, when plain, and a company from the organiser's
//   own domain (meetings/behaviour/about.ts, PANT-3003). Cover can also use checked Agenda items as data.
import { createHash } from 'node:crypto';
import { bookedHere, selectInvitations } from '../calendar/select.js';
import {
  type CalendarEvent,
  type CalendarListResult,
  CalendarListResultSchema,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../contracts/calendar.js';
import type { OtherCalendarRead } from '../contracts/other-calendars.js';
import { invitationAgenda } from './cover/agenda.js';
import { parseInvite } from './invite/parse.js';
import type { NotesSync } from './notes-sync.js';
import { invitationSign } from './operator-there.js';
import { expectedPeople } from './people.js';
import { decide, limitOf, type PolicyDay, type PolicyInvitation } from './policy.js';
import type { JoinRules } from './rules.js';
import type { SentFor } from './sent-for.js';
import type { PublishMeeting } from './state-events.js';
import {
  MEETING_STORE_STATES,
  type MeetingDecision,
  type MeetingOccurrence,
  type MeetingStore,
  type MeetingStoreState,
  type StoredMeeting,
} from './store.js';
import type { CalendarSyncState, SyncFailure } from './sync-state.js';

/** How far ahead the calendar is read. */
export const SYNC_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** The first wait after a failed read; each further one doubles it. */
export const SYNC_RETRY_MS = 30_000;
/** The longest wait between two failed reads. */
export const SYNC_RETRY_CAP_MS = 15 * 60_000;
/** A read asked for this soon after another one is answered from it. */
export const SYNC_MIN_INTERVAL_MS = 10_000;
/** The longest one read may take, whatever the adapter does. */
export const SYNC_READ_LIMIT_MS = 60_000;
/** The most invitations taken from one read: anyone can send them. */
export const SYNC_MAX_INVITATIONS = 500;

const TITLE_MAX = 500;
const ADDRESS_MAX = 320;
const UID_MAX = 1_000;

export type SyncCounts = Partial<Record<MeetingStoreState, number>>;

export type SyncOutcome =
  | {
      ok: true;
      /** When the calendar was read. */
      readAt: string;
      complete: boolean;
      /** The invitations of the window by their state afterwards, with those that are gone as `cancelled`. */
      counts: SyncCounts;
      /** Meetings that are new or not as they were. */
      changed: number;
    }
  | { ok: false; reason: SyncFailure }
  /** No calendar is chosen, or the reading was stopped. */
  | { ok: false; reason: 'no_calendar' | 'stopped' };

/** What the sync follows beside the receptionist's own invitations: only the meetings that were sent for. */
export interface SentMeetings {
  /** Those that end after `from` and may still change. */
  list(from: string): Promise<SentFor[]>;
  /** Whether a meeting is sent for right now; it can be while a read is under way. */
  has(meetingId: string): Promise<boolean>;
  /** Reads one of the operator's calendars. A failure leaves its meetings as they are. */
  read(calendar: string, window: CalendarWindow, signal: AbortSignal): Promise<OtherCalendarRead>;
  /** Follows a single event to its new start; returns the meeting it is now. */
  follow(sent: SentFor, originalStart: string): Promise<string>;
}

export interface CalendarSyncDeps {
  /** The receptionist's calendar; undefined when none is chosen. Throws when it cannot be started. */
  reader(): Promise<CalendarReader | undefined>;
  store: Pick<MeetingStore, 'put' | 'get' | 'invitations' | 'settle'>;
  rules(): Promise<JoinRules>;
  publish: PublishMeeting;
  /** How the reads went before this process began. */
  earlier?: CalendarSyncState;
  /** Keeps how the reads go, for `doctor` and `status`. */
  report(state: CalendarSyncState | undefined): Promise<void>;
  now(): number;
  /** This receptionist's slug: an event it booked is marked with it (PANT-3220). */
  receptionist?: string;
  /** The provider's ids of the events this receptionist's own booking store holds as booked. */
  booked?(): Promise<ReadonlySet<string>>;
  /**
   * Called once for each meeting the sync stores for the first time (PANT-3387), with the provider's id of the
   * event when this receptionist booked it. A failure here is said and changes nothing that was stored.
   */
  added?(meeting: StoredMeeting, bookedEvent: string | undefined): Promise<void>;
  /** The meetings the operator sent an assistant to from their own calendars (PANT-3758). */
  sent?: SentMeetings;
  /** The operator's own meetings it takes notes in (PANT-4248). */
  notes?: NotesSync;
  /** Says what went wrong in `added`. */
  warn?(error: unknown, message: string): void;
}

export interface CalendarSync {
  /** Reads the calendar now, or answers from a read that runs or has only just ended. */
  run(): Promise<SyncOutcome>;
  /** Whether a read is due: the interval or the retry is over, or the last one began before `fresh`. */
  due(everyMs: number, fresh?: number): boolean;
  /** Ends a read under way; no other one starts. */
  stop(): Promise<void>;
}

export const keyOf = (uid: string, originalStart: string): string => `${uid}\n${new Date(originalStart).toISOString()}`;

/** The uid as it is stored. One that is too long is named by its digest, so two never become one. */
export const uidOf = ({ uid }: Pick<CalendarEvent, 'uid'>): string =>
  uid.length <= UID_MAX ? uid : `sha256:${createHash('sha256').update(uid).digest('hex')}`;

/** One event as the store takes it, with what the join policy asks about it. Text of it is stored, never read. */
export function occurrenceOf(
  event: CalendarEvent,
  rules: JoinRules,
  /** It was read from one of the operator's own calendars, so what it says of its owner is their answer. */
  theirs = false,
): { occurrence: MeetingOccurrence; invitation: PolicyInvitation } {
  const { platform, link, dialIn, reason } = parseInvite(
    {
      ...(event.conference ? { conference: event.conference } : {}),
      location: event.text.location,
      description: event.text.description,
    },
    { allowedCountries: rules.countries },
  );
  const target = { ...(link === undefined ? {} : { link }), ...(dialIn === undefined ? {} : { dialIn }) };
  const address = event.organiser?.address;
  const organiser = address !== undefined && address.length <= ADDRESS_MAX ? { organiser: address } : {};
  const operatorSign = invitationSign(event, rules.operatorAddresses, theirs);
  const title = event.text.summary.slice(0, TITLE_MAX);
  const agenda = invitationAgenda(event.text.description);
  return {
    occurrence: {
      origin: 'invitation',
      eventUid: uidOf(event),
      originalStart: event.originalStart,
      sequence: event.sequence,
      startsAt: event.start,
      endsAt: event.end,
      platform,
      target,
      ...organiser,
      ...(agenda.length ? { agenda } : {}),
      ...(title === '' ? {} : { title }),
      ...expectedPeople(event, rules.settings),
      ...(operatorSign === undefined ? {} : { operatorSign }),
    },
    invitation: {
      ...organiser,
      startsAt: Date.parse(event.start),
      endsAt: Date.parse(event.end),
      wayIn: reason === 'number_not_allowed' ? reason : rules.wayIn({ platform, ...target }),
      ...(rules.takesLastCall({ platform, ...target }) ? { takesLastCall: true } : {}),
      cancelled: event.status === 'cancelled',
    },
  };
}

/** The operator sent for it: that is their yes, and the limits on joining still apply, as to an approval. */
function decideSent(invitation: PolicyInvitation, rules: JoinRules, day: PolicyDay, now: number): MeetingDecision {
  const limit = limitOf(invitation, rules.settings, day, now);
  // Sent for before anybody said that it takes the last call: that is asked first.
  if (limit === undefined && invitation.takesLastCall === true) return { act: 'hold', reason: 'no_line_free' };
  if (limit === undefined) return { act: 'join', reason: 'operator' };
  return limit === 'daily_cap' ? { act: 'hold', reason: limit } : { act: 'skip', reason: limit };
}

const reasonOf = (error: unknown): SyncFailure => (error instanceof CalendarReadError ? error.reason : 'unavailable');

export function createCalendarSync(deps: CalendarSyncDeps): CalendarSync {
  const { store, now, receptionist } = deps;
  const stopping = new AbortController();
  let running: Promise<SyncOutcome> | undefined;
  let last: { startedAt: number; endedAt: number; outcome: SyncOutcome } | undefined;
  let lastGood = deps.earlier?.readAt ?? null;
  let failures = 0;
  let failingSince = deps.earlier?.failing?.since;

  /** The adapter's answer, or its failure; an adapter that does not listen to the signal is left behind. */
  const read = async (reader: CalendarReader, from: number): Promise<CalendarListResult> => {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(SYNC_READ_LIMIT_MS)]);
    const window = { from: new Date(from).toISOString(), to: new Date(from + SYNC_WINDOW_MS).toISOString() };
    const stopped = new Promise<never>((_resolve, reject) => {
      const onAbort = () => reject(new CalendarReadError(stopping.signal.aborted ? 'aborted' : 'timeout'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    const answer = CalendarListResultSchema.safeParse(await Promise.race([reader.list(window, signal), stopped]));
    if (!answer.success) throw new CalendarReadError('invalid_calendar');
    return answer.data;
  };

  /** Stores one invitation; returns the meeting as it is afterwards, and whether it is as it was. */
  const take = async (
    event: CalendarEvent,
    known: StoredMeeting | undefined,
    rules: JoinRules,
    booked: ReadonlySet<string> | undefined,
    sent: boolean,
    /** Read from a calendar of the operator's, not from the receptionist's own. */
    theirs: boolean,
  ): Promise<{ meeting: StoredMeeting; changed: boolean } | undefined> => {
    const cancelled = event.status === 'cancelled';
    // Cancelled before it was ever known: there is nothing to keep.
    if (cancelled && known === undefined) return undefined;
    const { occurrence, invitation } = occurrenceOf(event, rules, theirs);
    const { id } = await store.put(occurrence, (day) =>
      sent ? decideSent(invitation, rules, day, now()) : decide(invitation, rules.settings, day, now()),
    );
    const meeting = await store.get(id);
    if (meeting === undefined) return undefined;
    if (known === undefined && !cancelled && deps.added !== undefined) {
      const mine =
        booked !== undefined && bookedHere(event, { ...(receptionist === undefined ? {} : { receptionist }), booked });
      await deps
        .added(meeting, mine ? event.booked?.event : undefined)
        .catch((error: unknown) => deps.warn?.(error, 'the assistant of a new meeting was not picked'));
    }
    const changed =
      known === undefined ||
      known.state !== meeting.state ||
      known.reason !== meeting.reason ||
      known.startsAt !== meeting.startsAt ||
      known.endsAt !== meeting.endsAt;
    return { meeting, changed };
  };

  /**
   * The events the operator sent for, by what they are known by, and the meetings whose calendar could not be
   * read: those stay as they are. Everything else on those calendars is dropped here, unstored and unlogged.
   */
  const followSent = async (from: string, window: CalendarWindow) => {
    const events = new Map<string, CalendarEvent>();
    const unread = new Set<string>();
    const wanted = (await deps.sent?.list(from)) ?? [];
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(SYNC_READ_LIMIT_MS)]);
    await Promise.all(
      [...new Set(wanted.map(({ calendar }) => calendar))].map(async (calendar) => {
        const ours = wanted.filter((one) => one.calendar === calendar);
        const answer = await deps.sent?.read(calendar, window, signal).catch(() => undefined);
        for (const one of ours) {
          const same = answer?.events.filter(({ event }) => uidOf(event) === one.eventUid) ?? [];
          const key = keyOf(one.eventUid, one.originalStart);
          const found =
            same.find(({ event }) => keyOf(uidOf(event), event.originalStart) === key) ??
            same.find(({ event, series }) => !series && event.status !== 'cancelled');
          if (found === undefined) {
            if (answer?.complete !== true) unread.add(one.meetingId);
            continue;
          }
          const now = keyOf(one.eventUid, found.event.originalStart);
          if (now !== key) await deps.sent?.follow(one, found.event.originalStart);
          events.set(now, found.event);
        }
      }),
    );
    return { events, unread, wanted: new Set(wanted.map(({ meetingId }) => meetingId)) };
  };

  const once = async (startedAt: number): Promise<SyncOutcome> => {
    let answer: CalendarListResult;
    try {
      const reader = await deps.reader();
      if (reader === undefined) {
        failures = 0;
        failingSince = undefined;
        await deps.report(undefined);
        return { ok: false, reason: 'no_calendar' };
      }
      answer = await read(reader, startedAt);
    } catch (error) {
      if (stopping.signal.aborted) return { ok: false, reason: 'stopped' };
      const reason = reasonOf(error);
      failures += 1;
      failingSince ??= new Date(startedAt).toISOString();
      await deps.report({ readAt: lastGood, failing: { since: failingSince, reason } });
      return { ok: false, reason };
    }

    const readAt = new Date(startedAt).toISOString();
    const rules = await deps.rules();
    const { select, invite_address, trusted_organisers } = rules.settings;
    // Booked means joined (PANT-3220): an event this receptionist booked is kept whatever `select` says,
    // and then goes through the same policy, limits and dismissals as any other invitation.
    const booked = deps.receptionist === undefined ? undefined : await deps.booked?.();
    const invitations = selectInvitations(answer.events, {
      select,
      trusted: trusted_organisers,
      ...(invite_address === undefined ? {} : { inviteAddress: invite_address }),
      ...(deps.receptionist === undefined ? {} : { receptionist: deps.receptionist }),
      ...(booked === undefined ? {} : { booked }),
    });
    const complete = answer.complete && invitations.length <= SYNC_MAX_INVITATIONS;
    const until = startedAt + SYNC_WINDOW_MS;
    const sent = await followSent(readAt, { from: readAt, to: new Date(until).toISOString() });
    if (stopping.signal.aborted) return { ok: false, reason: 'stopped' };
    // Which of the operator's own meetings it takes notes in (PANT-4248); they are planned after the invitations.
    const byName = new Set(
      selectInvitations(invitations, {
        select: 'attendee',
        ...(invite_address === undefined ? {} : { inviteAddress: invite_address }),
        ...(receptionist === undefined ? {} : { receptionist }),
        ...(booked === undefined ? {} : { booked }),
      }),
    );
    const notes = await deps.notes?.begin({
      window: { from: readAt, to: new Date(until).toISOString() },
      rules,
      invitations: invitations.slice(0, SYNC_MAX_INVITATIONS),
      invited: (event) => byName.has(event),
      signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(SYNC_READ_LIMIT_MS)]),
    });
    const known = new Map(
      (await store.invitations(readAt)).map((meeting) => [keyOf(meeting.eventUid, meeting.originalStart), meeting]),
    );
    const counts: Record<string, number> = {};
    const states = new Map<string, MeetingStoreState>();
    let changes = 0;
    const seen = new Set<string>();
    const own = invitations.slice(0, SYNC_MAX_INVITATIONS);
    const invited = new Set(own.map((event) => keyOf(uidOf(event), event.originalStart)));
    const alsoSent = [...sent.events].filter(([key]) => !invited.has(key)).map(([, event]) => event);
    for (const event of [...own, ...alsoSent]) {
      if (stopping.signal.aborted) return { ok: false, reason: 'stopped' };
      const key = keyOf(uidOf(event), event.originalStart);
      seen.add(key);
      if (notes?.taken.has(key) && !sent.events.has(key)) continue;
      const taken = await take(event, known.get(key), rules, booked, sent.events.has(key), !invited.has(key));
      if (taken === undefined) continue;
      known.set(key, taken.meeting);
      states.set(key, taken.meeting.state);
      if (!taken.changed) continue;
      changes += 1;
      deps.publish(taken.meeting);
    }

    if (complete) {
      for (const [key, meeting] of known) {
        if (seen.has(key) || Date.parse(meeting.startsAt) >= until || sent.unread.has(meeting.id)) continue;
        // Sent for after this read of the calendars began: the next one looks for it.
        if (!sent.wanted.has(meeting.id) && (await deps.sent?.has(meeting.id)) === true) continue;
        // Only the calendars it was read from say whether one it takes notes in is gone.
        if ((await deps.notes?.has(meeting.id)) === true) continue;
        const gone = await store.settle(meeting.id, ({ meeting: { state } }) =>
          state === 'held' || state === 'scheduled' || state === 'skipped'
            ? { to: 'cancelled', reason: 'cancelled' }
            : undefined,
        );
        if (gone === undefined) continue;
        states.set(key, gone.state);
        changes += 1;
        deps.publish(gone);
      }
    }
    for (const meeting of (await notes?.finish()) ?? []) {
      states.set(keyOf(meeting.eventUid, meeting.originalStart), meeting.state);
      changes += 1;
      deps.publish(meeting);
    }
    for (const state of states.values()) counts[state] = (counts[state] ?? 0) + 1;

    failures = 0;
    failingSince = undefined;
    lastGood = readAt;
    await deps.report({ readAt, failing: null });
    const ordered = MEETING_STORE_STATES.filter((state) => counts[state] !== undefined);
    return {
      ok: true,
      readAt,
      complete,
      counts: Object.fromEntries(ordered.map((state) => [state, counts[state] as number])),
      changed: changes,
    };
  };

  return {
    run() {
      if (running !== undefined) return running;
      if (stopping.signal.aborted) return Promise.resolve({ ok: false, reason: 'stopped' });
      if (last !== undefined && now() - last.endedAt < SYNC_MIN_INTERVAL_MS) return Promise.resolve(last.outcome);
      const startedAt = now();
      running = once(startedAt)
        .then(
          (outcome) => {
            last = { startedAt, endedAt: now(), outcome };
            return outcome;
          },
          (error: unknown) => {
            // The store refused: the next read waits like after any other failure.
            failures += 1;
            last = { startedAt, endedAt: now(), outcome: { ok: false, reason: 'unavailable' } };
            throw error;
          },
        )
        .finally(() => {
          running = undefined;
        });
      return running;
    },

    due(everyMs, fresh = 0) {
      if (running !== undefined || stopping.signal.aborted) return false;
      if (last === undefined || last.startedAt < fresh) return true;
      const wait = failures === 0 ? everyMs : Math.min(SYNC_RETRY_MS * 2 ** (failures - 1), SYNC_RETRY_CAP_MS);
      return now() - last.startedAt >= wait;
    },

    async stop() {
      stopping.abort();
      await running?.catch(() => undefined);
    },
  };
}
