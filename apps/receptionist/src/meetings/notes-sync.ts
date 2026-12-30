// "Take notes in my meetings" (PANT-4248): on each read of the calendar, the operator's own meetings that they
// organised or accepted are planned too, to take notes in. ./notes-for.ts says which ones, ./notes-claims.ts keeps
// two receptionists from going to the same one, and ./sync.ts calls this around its own invitations.
//
// - An event the switch is not for is dropped here, unstored and unlogged, and uses no daily join.
// - The limits on joining apply as to an invitation. A meeting already planned keeps its time; one that overlaps it
//   stays `skipped`, and the operator is told and can choose (../core/your-calendars.ts).
// - Where the receptionist is invited too and would join by itself, that invitation is what is joined.
import type { CalendarEvent, CalendarWindow } from '../contracts/calendar.js';
import type { OtherCalendarRead } from '../contracts/other-calendars.js';
import type { Store } from '../store/sqlite.js';
import { claimKeys, type NoteClaims } from './notes-claims.js';
import { grouped, type MeetingCopy, notesAnswer, phoneKeyOf, yesOf } from './notes-for.js';
import { isForNotes, markNotes, type NotesMark, notesMarks, noteUncovered, unmarkNotes } from './notes-marks.js';
import { limitOf, type PolicyDay, type PolicyInvitation } from './policy.js';
import type { JoinRules } from './rules.js';
import { isSent, isWithdrawn } from './sent-for.js';
import { createMeetingStore, type MeetingDecision, type StoredMeeting } from './store.js';
import { keyOf, occurrenceOf, SYNC_MAX_INVITATIONS, uidOf } from './sync.js';

export interface NotesSyncDeps {
  /** The receptionist's own file. */
  store: Store;
  receptionistId: string;
  /** Reads one of the operator's calendars. A failure leaves its meetings as they are. */
  read(calendar: string, window: CalendarWindow, signal: AbortSignal): Promise<OtherCalendarRead>;
  /** Runs with the claims of the install open. */
  claims<T>(run: (claims: NoteClaims) => Promise<T>): Promise<T>;
  /** Called once for each meeting stored for the first time. */
  added?(meeting: StoredMeeting): Promise<void>;
  now(): number;
}

export interface NotesRound {
  window: CalendarWindow;
  rules: JoinRules;
  /** The receptionist's own invitations of this read, cancelled ones too. */
  invitations: readonly CalendarEvent[];
  /** Whether it was invited to this one by name or booked it itself, and is not only shown it by `every_event`. */
  invited(event: CalendarEvent): boolean;
  signal: AbortSignal;
}

export interface NotesPlan {
  /** Invitations that are joined for notes instead; the sync leaves them alone. */
  taken: ReadonlySet<string>;
  /** Plans the meetings, once the receptionist's own invitations have their time. Returns those that changed. */
  finish(): Promise<StoredMeeting[]>;
}

export interface NotesSync {
  /** Undefined when the switch is off and nothing is left of it. */
  begin(round: NotesRound): Promise<NotesPlan | undefined>;
  /** Whether it takes notes in this meeting; the operator can choose one while a read is under way. */
  has(meetingId: string): Promise<boolean>;
}

const OPEN: readonly StoredMeeting['state'][] = ['held', 'scheduled', 'skipped'];
const COMING: readonly StoredMeeting['state'][] = ['scheduled', 'joining', 'in_meeting'];
/** Another receptionist must not go in where this one goes, is or was. */
export const CLAIMS_KEPT: readonly StoredMeeting['state'][] = [...COMING, 'ended', 'failed', 'missed'];

/** The limits of the policy, with no more meetings at once than its way in by link can hold. */
export function notesLimit(
  meeting: Omit<PolicyInvitation, 'organiser'>,
  { settings, linkSeats }: JoinRules,
  day: PolicyDay,
  now: number,
) {
  const most = Math.min(settings.max_concurrent_meetings, linkSeats ?? Number.POSITIVE_INFINITY);
  return limitOf(meeting, { ...settings, max_concurrent_meetings: most }, day, now);
}

const decideNotes = (invitation: PolicyInvitation, rules: JoinRules, day: PolicyDay, now: number): MeetingDecision => {
  const limit = notesLimit(invitation, rules, day, now);
  if (limit === undefined && invitation.takesLastCall === true) return { act: 'hold', reason: 'no_line_free' };
  if (limit === undefined) return { act: 'join', reason: 'your_meeting' };
  return limit === 'daily_cap' ? { act: 'hold', reason: limit } : { act: 'skip', reason: limit };
};

/** Takes a planned meeting back because the switch is not for it any more. */
export async function dropNotes(tx: Store, id: string, now: () => number): Promise<StoredMeeting | undefined> {
  await unmarkNotes(tx, id);
  return createMeetingStore(tx, now).settle(id, ({ meeting: { state } }) =>
    OPEN.includes(state) ? { to: 'cancelled', reason: 'cancelled' } : undefined,
  );
}

/** Every copy of a meeting it could go to: one with a link, or with a number where notes are taken by phone too. */
export function copiesOf(
  read: readonly { event: CalendarEvent; series: boolean }[],
  calendar: string | null,
  rules: JoinRules,
): MeetingCopy[] {
  return read.flatMap(({ event, series }) => {
    if (event.status === 'cancelled') return [];
    const { platform, target } = occurrenceOf(event, rules).occurrence;
    const link = target.link ?? (rules.notesByPhone ? phoneKeyOf(target.dialIn) : undefined);
    if (link === undefined) return [];
    const byPhone = rules.notesByPhone && target.dialIn !== undefined && platform !== 'google_meet';
    const key = keyOf(uidOf(event), event.originalStart);
    return [{ key, calendar, event, link, platform, series, ...(byPhone ? { byPhone } : {}) }];
  });
}

export const claimsOf = (copies: readonly MeetingCopy[]): string[] => [
  ...new Set(copies.flatMap(({ event, link, series }) => claimKeys(uidOf(event), event, link, series))),
];

interface Wanted {
  copies: MeetingCopy[];
  yes: MeetingCopy;
}

export function createNotesSync(deps: NotesSyncDeps): NotesSync {
  const { store, now } = deps;
  const meetings = createMeetingStore(store, now);

  return {
    has: (meetingId) => isForNotes(store, meetingId),

    async begin({ window, rules, invitations, invited, signal }) {
      const { notes_calendars: calendars, auto_join, trusted_organisers: trusted } = rules.settings;
      const marks = await notesMarks(store, window.from);
      if (calendars.length === 0 && marks.length === 0) return undefined;

      const unread = new Set<string>();
      const copies = copiesOf(
        invitations.map((event) => ({ event, series: true })),
        null,
        rules,
      );
      const reads = await Promise.all(
        calendars.map(async (calendar) => ({
          calendar,
          answer: await deps.read(calendar, window, signal).catch(() => undefined),
        })),
      );
      for (const { calendar, answer } of reads) {
        if (answer?.complete !== true) unread.add(calendar);
        copies.push(...copiesOf(answer?.events ?? [], calendar, rules));
      }

      /** Joined as an invitation: it was asked in by name, and it does not have to wait for the operator. */
      const goesInvited = ({ calendar, event }: MeetingCopy): boolean =>
        calendar === null &&
        invited(event) &&
        (auto_join === 'anyone' ||
          (auto_join !== 'off' && event.organiser !== undefined && trusted.includes(event.organiser.address)));
      const wanted: Wanted[] = [];
      const refused = new Set<string>();
      for (const group of grouped(copies)) {
        const theirs = group.filter(({ calendar }) => calendar !== null);
        if (theirs.length === 0) continue;
        const yes = notesAnswer(theirs) === 'yes' ? yesOf(theirs) : undefined;
        if (yes === undefined || group.some(goesInvited)) for (const { key } of group) refused.add(key);
        else wanted.push({ copies: group, yes });
      }
      const taken = new Set(wanted.flatMap(({ copies }) => copies.map(({ key }) => key)));

      // What was planned before and is not wanted now is taken back first: its time is free again.
      const changed = new Map<string, StoredMeeting>();
      const drop = async (id: string) => {
        const gone = await store.transaction((tx) => dropNotes(tx, id, now));
        if (gone !== undefined) changed.set(id, gone);
      };
      const asInvited = new Set(invitations.map((event) => keyOf(uidOf(event), event.originalStart)));
      for (const mark of marks) {
        const key = keyOf(mark.eventUid, mark.originalStart);
        if (!OPEN.includes(mark.state) || taken.has(key)) continue;
        // The sync decides about it as about any invitation.
        if (asInvited.has(key)) await unmarkNotes(store, mark.meetingId);
        else if (refused.has(key) || !unread.has(mark.calendar)) await drop(mark.meetingId);
      }

      const plan = async (claims: NoteClaims): Promise<void> => {
        const stored = [
          ...(await meetings.invitations(window.from)),
          ...(await meetings.list(50)).filter(({ origin, endsAt }) => origin === 'operator' && endsAt > window.from),
        ];
        const marked = new Set((await notesMarks(store, window.from)).map(({ meetingId }) => meetingId));
        const knownFor = ({ copies }: Wanted): StoredMeeting[] => {
          const keys = new Set(copies.map(({ key }) => key));
          return stored.filter((one) => keys.has(keyOf(one.eventUid, one.originalStart)));
        };
        const planned = (one: Wanted): boolean =>
          knownFor(one).some(({ id, state }) => marked.has(id) && state === 'scheduled');
        // One that has its time keeps it; then the earliest first.
        const order = wanted
          .map((one) => ({ one, first: planned(one) ? 0 : 1 }))
          .sort(
            (a, b) =>
              a.first - b.first ||
              Date.parse(a.one.yes.event.start) - Date.parse(b.one.yes.event.start) ||
              (a.one.yes.key < b.one.yes.key ? -1 : 1),
          )
          .slice(0, SYNC_MAX_INVITATIONS);

        for (const { one } of order) {
          if (signal.aborted) return;
          const known = knownFor(one);
          const mine = known.filter(({ id }) => marked.has(id));
          const kept =
            mine.find(({ state }) => COMING.includes(state)) ??
            mine[0] ??
            known.find(({ state }) => COMING.includes(state)) ??
            known[0];
          for (const { id, state } of mine) if (id !== kept?.id && OPEN.includes(state)) await drop(id);
          const out = async () => {
            if (kept !== undefined && marked.has(kept.id) && OPEN.includes(kept.state)) await drop(kept.id);
          };

          if (kept !== undefined && !marked.has(kept.id)) {
            // The operator dealt with this very meeting before: what they said stands.
            const theirs = kept.state === 'scheduled' && kept.reason === 'operator';
            if (theirs || (await isSent(store, kept.id))) continue;
          }
          if (known.some(({ state }) => !OPEN.includes(state) && state !== 'cancelled' && state !== 'missed')) continue;
          let withdrawn = false;
          for (const { id } of known) withdrawn ||= await isWithdrawn(store, id);
          if (withdrawn) continue;
          // Under the name it is stored by; the operator's own copy of it first.
          const named = one.copies.filter(
            ({ key }) => kept !== undefined && key === keyOf(kept.eventUid, kept.originalStart),
          );
          const copy = named.find(({ calendar }) => calendar !== null) ?? named[0] ?? one.yes;
          const { occurrence, invitation } = occurrenceOf(copy.event, rules);
          const late = notesLimit(invitation, rules, { joins: 0, taken: [] }, now()) === 'too_late';
          if (late && (kept === undefined || kept.state === 'cancelled')) continue;
          if (await goesAnyway(copy, known)) {
            await out();
            continue;
          }
          const keys = claimsOf(one.copies);
          if ((await claims.claim(deps.receptionistId, keys, copy.event.end)) !== 'mine') {
            await out();
            continue;
          }
          const mark = { calendar: copy.calendar ?? (one.yes.calendar as string), claims: keys };
          const sameKey = kept !== undefined && copy.key === keyOf(kept.eventUid, kept.originalStart);
          const { id } = await store.transaction(async (tx) => {
            if (sameKey) await markNotes(tx, kept.id, mark, now());
            return createMeetingStore(tx, now).put(
              occurrence,
              (day) => decideNotes(invitation, rules, day, now()),
              (inner, added) => markNotes(inner, added, mark, now()),
            );
          });
          const after = await meetings.get(id);
          if (after === undefined) continue;
          const before = stored.find((one) => one.id === id);
          if (before === undefined) await deps.added?.(after);
          const same =
            before !== undefined &&
            before.state === after.state &&
            before.reason === after.reason &&
            before.startsAt === after.startsAt &&
            before.endsAt === after.endsAt;
          if (!same) changed.set(id, after);
          if (after.state === 'cancelled') await unmarkNotes(store, id);
        }

        async function goesAnyway(copy: MeetingCopy, known: readonly StoredMeeting[]): Promise<boolean> {
          const [from, until] = [Date.parse(copy.event.start), Date.parse(copy.event.end)];
          for (const one of await meetings.list(SYNC_MAX_INVITATIONS)) {
            if (!COMING.includes(one.state) || known.some(({ id }) => id === one.id)) continue;
            if (Date.parse(one.startsAt) >= until || Date.parse(one.endsAt) <= from) continue;
            const target = await meetings.target(one.id);
            if ((target?.link ?? phoneKeyOf(target?.dialIn)) === copy.link) return true;
          }
          return false;
        }
      };

      return {
        taken,
        finish: () =>
          deps.claims(async (claims) => {
            await plan(claims);
            const kept = (await notesMarks(store, window.from)).filter(({ state }) => CLAIMS_KEPT.includes(state));
            await claims.release(
              deps.receptionistId,
              kept.flatMap((mark: NotesMark) => mark.claims),
              now(),
            );
            await noteUncovered(store, now());
            return [...changed.values()];
          }),
      };
    },
  };
}
