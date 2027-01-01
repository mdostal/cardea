// The operator's own calendars on the Meetings page (PANT-3758): which ones are shown, the coming meetings on
// them, and sending an assistant to one. The meetings are read live each time and nothing of them is stored until
// the operator sends for one; then that one is planned as an invitation is, and the calendar sync follows it.
//
// - Names, titles and organisers are the operator's private data: they leave only through operations that need
//   `read_sensitive`, marked as outside text. No prompt, caller or log is given any of it.
// - "Take notes in my meetings" (PANT-4248) is switched here too; ../meetings/notes-sync.ts plans what it is for.
// - A calendar is only ever read here. What a caller learns of one that counts as busy is that a time is not free.
import { createHash } from 'node:crypto';
import type { Registry } from '@cardea/conversation';
import { pickMeetingAssistant } from '../assistants/meeting.js';
import {
  type CalendarOption,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../contracts/calendar.js';
import type { MeetingPlatform } from '../contracts/meeting.js';
import { CalendarListNotAllowedError, type OtherCalendars, otherCalendarsOf } from '../contracts/other-calendars.js';
import type { HomePath } from '../home/resolve.js';
import { type JoinerKinds, joinerChoices, usableWays } from '../meetings/joiners.js';
import type { NoteClaims } from '../meetings/notes-claims.js';
import {
  grouped,
  type MeetingCopy,
  type NotesAnswer,
  type NotesState,
  notesAnswer,
  yesOf,
} from '../meetings/notes-for.js';
import { isForNotes, markNotes, markPassedOver, notesMarks } from '../meetings/notes-marks.js';
import { CLAIMS_KEPT, claimsOf, dropNotes, notesLimit } from '../meetings/notes-sync.js';
import { noteOperatorAnswer } from '../meetings/operator-there.js';
import { PLATFORM_NAMES } from '../meetings/platform-names.js';
import type { WayIn } from '../meetings/policy.js';
import { type JoinRules, joinRulesOf } from '../meetings/rules.js';
import { clearWithdrawn, isWithdrawn, markSent, markWithdrawn } from '../meetings/sent-for.js';
import { createMeetingStore, type MeetingStore, type StoredMeeting } from '../meetings/store.js';
import { keyOf, occurrenceOf, SYNC_WINDOW_MS, uidOf } from '../meetings/sync.js';
import type { ChangeBy, MeetingActionResult, YourCalendarSettings } from '../operations/types.js';
import { CalendarPolicySchema } from '../policy/schema.js';
import { readCalendarPolicy, writeCalendarPolicy } from '../policy/store.js';
import { openInstalledRegistry } from '../settings/install.js';
import { widensNotes } from '../settings/protected.js';
import { bookingOf, meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import type { HomeRuntime } from './adapters.js';
import { joinFactsOf } from './calls-at-once.js';
import { withJoinerCheck } from './meetings.js';
import { assertJoinable, auditMeeting, LIMIT_TEXT, MeetingRefusal, withReceptionistFile } from './meetings-access.js';

/** The longest one look at the calendars may take. */
const READ_LIMIT_MS = 25_000;
const DAY_MS = 24 * 60 * 60_000;
/** The most meetings one answer holds. */
export const YOUR_MEETINGS_MAX = 200;

/** Why there is nothing to show, with the way to fix it, in plain words and fixed text. */
export interface CalendarsProblem {
  code: 'not_connected' | 'not_allowed' | 'not_read';
  says: string;
  fix: string;
}

const RECONNECT =
  'Open Calendar in Cardea, go to the page that connects a calendar, choose Google Calendar and press Connect Google. This receptionist then also books on Google Calendar.';
const NOT_CONNECTED: CalendarsProblem = {
  code: 'not_connected',
  says: 'No Google account is connected for reading calendars.',
  fix: RECONNECT,
};
const NOT_ALLOWED: CalendarsProblem = {
  code: 'not_allowed',
  says: 'Google lets Cardea read one calendar, but not see which other calendars you have.',
  fix: `${RECONNECT} Google then asks you to let Cardea see your calendars.`,
};
const NOT_READ: CalendarsProblem = {
  code: 'not_read',
  says: 'Google did not answer just now.',
  fix: 'Try again in a minute.',
};

/** Said before the press and by Send itself (docs/meetings.md, "Your own calendars"). */
const cannotEnter = (platform: MeetingPlatform): string =>
  `The assistant cannot go into ${PLATFORM_NAMES[platform]} yet. Have it dial in by phone, or ask for a Google Meet link.`;

export interface YourCalendar {
  id: string;
  /** From the account; null for one that is chosen and that the account no longer lists. */
  name: string | null;
  shown: boolean;
  busy: boolean;
  /** Notes are taken in the meetings of this one that the operator organised or accepted (PANT-4248). */
  notes: boolean;
  /** Whether that can be switched on: the calendar says what the operator answered, and it is their own. */
  canNote: boolean;
}

export interface YourMeeting {
  /** Names the meeting for `send`; it says nothing about it. */
  id: string;
  startsAt: string;
  endsAt: string;
  platform: MeetingPlatform;
  title: string;
  organiser: string | null;
  /** The names of the calendars it is on. */
  calendars: string[];
  /** Why the assistant cannot be sent to it at all, said before anybody presses Send; null when it can. */
  blocked: string | null;
  /** What Cardea already has planned or done for it. */
  meeting: { id: string; state: StoredMeeting['state'] } | null;
  /** Null when the switch is not on for a calendar it is on, or it is joined as an invitation. */
  notes: NotesState | null;
}

export interface SendTo {
  /** From the list. */
  id: string;
  /** Their answer to "Will you be there yourself?"; undefined when they were not asked. */
  there?: 'yes' | 'no' | undefined;
}

export interface YourCalendars {
  calendars(
    home: HomePath,
    slug: Slug,
  ): Promise<{ calendars: YourCalendar[]; perDay: number; problem: CalendarsProblem | null }>;
  /** The coming meetings with a video link, each once however many calendars it is on. */
  meetings(
    home: HomePath,
    slug: Slug,
  ): Promise<{
    chosen: number;
    /** For how many calendars "Take notes in my meetings" is on. */
    noted: number;
    unread: number;
    meetings: YourMeeting[];
    problem: CalendarsProblem | null;
  }>;
  /** Sends the receptionist's assistant to one of them. Asking again changes nothing. */
  send(home: HomePath, slug: Slug, wanted: SendTo, by: ChangeBy): Promise<MeetingActionResult>;
  /**
   * Takes notes in one the switch is for but that nobody goes to: it was left out, or another one is at that time.
   * That other one is then not joined, when it is one of the switch's too.
   */
  noteInstead(home: HomePath, slug: Slug, wanted: SendTo, by: ChangeBy): Promise<MeetingActionResult>;
  /** Takes it back out before it goes in; it can be sent again. `id` is the planned meeting's. */
  unsend(home: HomePath, slug: Slug, id: string, by: ChangeBy): Promise<MeetingActionResult>;
  /** Whether this joins more meetings than a person agreed to: one more calendar, or a higher number a day. */
  joinsMore(home: HomePath, slug: Slug, wanted: { calendars: readonly string[]; perDay?: number }): Promise<boolean>;
  /** "Take notes in my meetings": for which calendars, none turning it off, and how many joins a day. */
  takeNotes(
    home: HomePath,
    slug: Slug,
    wanted: { calendars: readonly string[]; perDay?: number },
    by: ChangeBy,
  ): Promise<{ ok: true; changed: boolean } | { ok: false; reason: string }>;
  /** Which calendars are shown and, when given, which count as busy. */
  choose(
    home: HomePath,
    slug: Slug,
    wanted: { show: readonly string[]; busy?: readonly string[] },
    by: ChangeBy & { approvalId?: string },
  ): Promise<{ ok: true; changed: boolean } | { ok: false; reason: string }>;
}

export interface YourCalendarsDeps {
  /** The adapters of this build: a joiner is asked which meetings it can go into. */
  registry: Pick<Registry, 'get'>;
  open(home: HomePath): HomeRuntime;
  kinds: JoinerKinds;
  settings: YourCalendarSettings;
  now?: () => number;
}

/** One meeting as one calendar of the operator has it. */
interface Copy extends MeetingCopy {
  id: string;
  calendar: string;
  /** The invitation has a number the receptionist may call. */
  dialIn: boolean;
}

const idOf = (key: string): string => createHash('sha256').update(key).digest('base64url').slice(0, 32);

/** The states in which it is going in, or is in. */
const COMING: readonly StoredMeeting['state'][] = ['scheduled', 'joining', 'in_meeting'];
/** Nothing is planned for it any more. */
const OVER: readonly StoredMeeting['state'][] = ['declined', 'ended', 'failed', 'missed', 'cancelled'];

/** Why "Take notes here instead" is refused. */
const NOT_FOR_NOTES: Readonly<Record<Exclude<NotesAnswer, 'yes'> | 'off', string>> = {
  off: '"Take notes in my meetings" is not on for a calendar with this meeting. Press Send instead.',
  declined: 'You declined this meeting, so nobody takes notes in it.',
  private: 'This meeting is marked private, so nobody takes notes in it.',
  unanswered: 'You have not accepted this meeting yet. Accept it in your calendar first.',
  unknown: 'Your calendar does not say that you accepted this meeting, so nobody takes notes in it.',
  no_meet_link:
    'Notes are not taken in meetings of this service: it is not switched on for notes, or nothing is set up to join it.',
};

/** What is stored for this meeting: under the name of one of its copies, or with the same link at the same time. */
async function storedFor(
  meetings: MeetingStore,
  group: readonly Copy[],
  stored: readonly StoredMeeting[],
): Promise<StoredMeeting | undefined> {
  const keys = new Set(group.map(({ key }) => key));
  const found: StoredMeeting[] = [];
  for (const one of stored) {
    if (keys.has(keyOf(one.eventUid, one.originalStart))) found.push(one);
    else if (group.some(({ event }) => Date.parse(event.start) === Date.parse(one.startsAt))) {
      const target = await meetings.target(one.id);
      if (target?.link !== undefined && group.some(({ link }) => link === target.link)) found.push(one);
    }
  }
  return found.find(({ state }) => COMING.includes(state)) ?? found[0];
}

export function createYourCalendars(deps: YourCalendarsDeps): YourCalendars {
  const now = deps.now ?? Date.now;

  const withCalendar = async <T>(
    home: HomePath,
    slug: Slug,
    use: (reader: CalendarReader | undefined, others: OtherCalendars | undefined, runtime: HomeRuntime) => Promise<T>,
  ): Promise<T> => {
    const runtime = deps.open(home);
    try {
      const calendar = await runtime.resolver.get(slug, CALENDAR_CAPABILITY).catch(() => ({ ok: false }) as const);
      if (!calendar.ok) return await use(undefined, undefined, runtime);
      return await use(calendar.instance as CalendarReader, otherCalendarsOf(calendar.instance), runtime);
    } finally {
      await runtime.close();
    }
  };

  const documentOf = async (home: HomePath, slug: Slug) =>
    (await withReceptionistFile(home, slug, readSettings)).document;

  /** The meetings of the chosen calendars in the coming week that have a video link; nothing is kept of them. */
  const look = async (
    others: OtherCalendars,
    chosen: readonly string[],
    document: Parameters<typeof joinRulesOf>[0],
  ) => {
    const from = now();
    const window: CalendarWindow = {
      from: new Date(from).toISOString(),
      to: new Date(from + SYNC_WINDOW_MS).toISOString(),
    };
    const signal = AbortSignal.timeout(READ_LIMIT_MS);
    const rules = joinRulesOf(document, deps.kinds);
    const answers = await Promise.allSettled(chosen.map((calendar) => others.read(calendar, window, signal)));
    const copies: Copy[] = [];
    let unread = 0;
    for (const [index, answer] of answers.entries()) {
      if (answer.status === 'rejected') {
        unread += 1;
        continue;
      }
      if (!answer.value.complete) unread += 1;
      for (const { event, series } of answer.value.events) {
        if (event.status === 'cancelled' || Date.parse(event.end) <= from) continue;
        const { target, platform } = occurrenceOf(event, rules).occurrence;
        const way = rules.forNotes({ platform, ...target });
        if (way === undefined) continue;
        const key = keyOf(uidOf(event), event.originalStart);
        copies.push({
          id: idOf(key),
          key,
          calendar: chosen[index] as string,
          event,
          ...way,
          platform,
          series,
          dialIn: target.dialIn !== undefined,
        });
      }
    }
    const failed = answers.filter(({ status }) => status === 'rejected').length;
    return { groups: grouped(copies), unread, failed, from: window.from };
  };

  /**
   * Why the assistant cannot go into these meetings, by platform (PANT-3879). A joiner by link says itself
   * whether it reaches a platform now; Google Meet is left to the join policy and the joiner's own check.
   */
  const blockedPlatforms = async (
    runtime: HomeRuntime,
    slug: Slug,
    document: Parameters<typeof joinRulesOf>[0],
    copies: readonly Copy[],
  ): Promise<Map<MeetingPlatform, string>> => {
    const asked = new Set(
      copies
        .filter(({ dialIn, platform }) => !(dialIn && usableWays(document, deps.kinds, platform).dialIn))
        .map(({ platform }) => platform),
    );
    asked.delete('google_meet');
    const blocked = new Map<MeetingPlatform, string>();
    if (asked.size === 0) return blocked;
    const reached = new Set<MeetingPlatform>();
    // Nobody has to go in where the service's own transcript is fetched (PANT-4312).
    for (const platform of asked)
      if (usableWays(document, deps.kinds, platform).afterwards === true) reached.add(platform);
    for (const { id, kind, settings } of joinerChoices(document, deps.kinds)) {
      const adapter = deps.registry.get(id);
      if (kind === 'dial_in' || adapter === undefined) continue;
      const inOrder = (platform: MeetingPlatform) =>
        joinerChoices(document, deps.kinds, platform).some((choice) => choice.id === id);
      const reaches = async (platform: MeetingPlatform) => {
        const answer = await withJoinerCheck(runtime, { slug, adapter, settings }, async (joiner) =>
          joiner.reaches === undefined ? true : joiner.reaches(platform),
        );
        return answer ?? true;
      };
      // One that cannot even be opened is for its own check to report, not a reason to refuse here.
      for (const platform of asked)
        if (inOrder(platform) && (await reaches(platform).catch(() => true))) reached.add(platform);
    }
    for (const platform of asked) if (!reached.has(platform)) blocked.set(platform, cannotEnter(platform));
    return blocked;
  };

  const blockedBy = (
    copy: Copy,
    document: Parameters<typeof joinRulesOf>[0],
    blocked: Map<MeetingPlatform, string>,
  ): string | null => {
    const ways = usableWays(document, deps.kinds, copy.platform);
    if (copy.dialIn && ways.dialIn) return null;
    const why = blocked.get(copy.platform);
    if (why === undefined) return null;
    // Its number is a way in that is only waiting for the operator's yes (PANT-4256).
    return copy.dialIn && ways.dialInOff === true ? `The assistant cannot be sent: ${LIMIT_TEXT.dial_in_off}` : why;
  };

  /** What may already be planned: invitations of the window, and the last meetings joined by hand. */
  const planned = async (meetings: MeetingStore, from: string): Promise<StoredMeeting[]> => {
    const byHand = (await meetings.list(50)).filter(({ origin, endsAt }) => origin === 'operator' && endsAt > from);
    return [...(await meetings.invitations(from)), ...byHand];
  };

  const refusing = async (run: () => Promise<MeetingActionResult>): Promise<MeetingActionResult> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
      throw error;
    }
  };

  const withClaims = async <T>(home: HomePath, run: (claims: NoteClaims) => Promise<T>): Promise<T> => {
    const registry = await openInstalledRegistry(home);
    try {
      return await run(registry.noteClaims);
    } finally {
      await registry.close();
    }
  };

  const withFileAndClaims = <T>(
    home: HomePath,
    slug: Slug,
    run: (store: ReceptionistStore, claims: NoteClaims) => Promise<T>,
  ): Promise<T> => withClaims(home, (claims) => withReceptionistFile(home, slug, (store) => run(store, claims)));

  /** What "Take notes in my meetings" makes of one meeting of the list. */
  const notesOf = async (
    store: ReceptionistStore,
    claims: NoteClaims,
    group: readonly Copy[],
    calendars: readonly string[],
    known: StoredMeeting | undefined,
  ): Promise<NotesState | null> => {
    const theirs = group.filter(({ calendar }) => calendars.includes(calendar));
    if (theirs.length === 0) return null;
    const marked = known !== undefined && (await isForNotes(store, known.id));
    if (known !== undefined && COMING.includes(known.state)) return marked ? 'goes' : null;
    const answer = notesAnswer(theirs);
    if (answer !== 'yes') return answer;
    if (known !== undefined && (await isWithdrawn(store, known.id))) return 'left_out';
    const claimed = await claims.look(store.receptionistId, claimsOf(theirs));
    if (claimed === 'left_out') return 'left_out';
    if (claimed === 'other') return 'other_receptionist';
    if (known === undefined || known.state === 'cancelled') return 'soon';
    if (!marked) return known.state === 'held' || known.state === 'skipped' ? 'soon' : null;
    if (known.reason === 'busy' || known.reason === 'daily_cap') return known.reason;
    return OVER.includes(known.state) ? null : 'soon';
  };

  /** The meeting `id` of the list, as the operator's calendars have it now. */
  const find = async (
    home: HomePath,
    slug: Slug,
    id: string,
    document: Parameters<typeof joinRulesOf>[0],
    calendars: readonly string[],
  ) =>
    withCalendar(home, slug, async (_reader, others, runtime) => {
      if (others === undefined) throw new MeetingRefusal(`${NOT_CONNECTED.says} ${NOT_CONNECTED.fix}`);
      const looked = await look(others, calendars, document);
      const group = looked.groups.find((copies) => copies.some((copy) => copy.id === id));
      const [first] = group ?? [];
      if (group === undefined || first === undefined) {
        throw new MeetingRefusal(
          looked.unread > 0
            ? 'One of your calendars could not be read just now, so nobody was sent. Try again in a minute.'
            : 'That meeting is not on the calendars you chose any more, so nobody was sent.',
        );
      }
      const platforms = await blockedPlatforms(runtime, slug, document, [first]);
      return { group, blocked: blockedBy(first, document, platforms) };
    });

  /** Sending to one that is over, or that was declined, is refused in the same words however it is asked. */
  const refuseOver = (known: StoredMeeting | undefined): void => {
    if (known?.state === 'declined') {
      throw new MeetingRefusal(
        'You declined this meeting before, and that cannot be taken back. When it begins, join it by its link.',
      );
    }
    if (known?.state === 'ended' || known?.state === 'failed') {
      throw new MeetingRefusal('The assistant was already sent to this meeting, and that is over.');
    }
  };

  /** Makes room for a meeting the operator chose: those at that time it would only take notes in are passed over. */
  const makeRoom = async (
    tx: Store,
    meetings: MeetingStore,
    wanted: { id?: string; startsAt: string; endsAt: string; wayIn: WayIn },
    rules: JoinRules,
  ): Promise<void> => {
    const [startsAt, endsAt] = [Date.parse(wanted.startsAt), Date.parse(wanted.endsAt)];
    const limit = async () =>
      notesLimit({ startsAt, endsAt, wayIn: wanted.wayIn, cancelled: false }, rules, await meetings.day(wanted), now());
    const others = (await notesMarks(tx, wanted.startsAt)).filter(
      (mark) => mark.meetingId !== wanted.id && mark.state === 'scheduled' && Date.parse(mark.startsAt) < endsAt,
    );
    let stops = await limit();
    for (const { meetingId } of others) {
      if (stops !== 'busy') break;
      await meetings.move(meetingId, 'skipped', { reason: 'busy' });
      await markPassedOver(tx, meetingId, now());
      stops = await limit();
    }
    if (stops !== undefined) throw new MeetingRefusal(`The meeting cannot be joined: ${LIMIT_TEXT[stops]}`);
  };

  return {
    async calendars(home, slug) {
      const {
        your_calendars: shown,
        notes_calendars: noted,
        max_joins_per_day: perDay,
      } = meetingsOf(await documentOf(home, slug));
      const busy = readCalendarPolicy(home, slug)?.policy.busy_calendars ?? [];
      const { listed, problem } = await withCalendar(home, slug, async (_reader, others) => {
        if (others === undefined) return { listed: [] as CalendarOption[], problem: NOT_CONNECTED };
        try {
          return { listed: await others.list(AbortSignal.timeout(READ_LIMIT_MS)), problem: null };
        } catch (error) {
          if (error instanceof CalendarListNotAllowedError) return { listed: [], problem: NOT_ALLOWED };
          if (!(error instanceof CalendarReadError)) throw error;
          const lost = error.reason === 'unauthorised' || error.reason === 'missing_secret';
          return { listed: [], problem: lost ? NOT_CONNECTED : NOT_READ };
        }
      });
      const names = new Map(listed.map(({ id, name }) => [id, name]));
      const owned = new Set(listed.filter((one) => one.owned === true).map(({ id }) => id));
      const ids = [...new Set([...names.keys(), ...shown, ...busy, ...noted])];
      return {
        problem,
        perDay,
        calendars: ids.map((id) => ({
          id,
          name: names.get(id) ?? null,
          shown: shown.includes(id),
          busy: busy.includes(id),
          notes: noted.includes(id),
          canNote: owned.has(id),
        })),
      };
    },

    async meetings(home, slug) {
      const document = await documentOf(home, slug);
      const { your_calendars: shown, notes_calendars: noted } = meetingsOf(document);
      const chosen = [...new Set([...shown, ...noted])];
      if (chosen.length === 0) return { chosen: 0, noted: 0, unread: 0, meetings: [], problem: null };
      return withCalendar(home, slug, async (_reader, others, runtime) => {
        if (others === undefined) {
          return {
            chosen: chosen.length,
            noted: noted.length,
            unread: chosen.length,
            meetings: [],
            problem: NOT_CONNECTED,
          };
        }
        const [{ groups, unread, failed, from }, listed] = await Promise.all([
          look(others, chosen, document),
          // Only for the names; without them a calendar goes by its id.
          others.list(AbortSignal.timeout(READ_LIMIT_MS)).catch(() => [] as CalendarOption[]),
        ]);
        const names = new Map(listed.map(({ id, name }) => [id, name]));
        const blocked = await blockedPlatforms(
          runtime,
          slug,
          document,
          groups.map(([first]) => first as Copy),
        );
        const meetings = await withFileAndClaims(home, slug, async (store, claims) => {
          const kept = createMeetingStore(store, now);
          const stored = await planned(kept, from);
          const rows: YourMeeting[] = [];
          for (const group of groups) {
            const [first] = group as [Copy];
            const known = await storedFor(kept, group, stored);
            rows.push({
              id: first.id,
              startsAt: first.event.start,
              endsAt: first.event.end,
              platform: first.platform,
              title: first.event.text.summary,
              organiser: first.event.organiser?.address ?? null,
              calendars: [...new Set(group.map(({ calendar }) => names.get(calendar) || calendar))],
              blocked: blockedBy(first, document, blocked),
              meeting: known === undefined ? null : { id: known.id, state: known.state },
              notes: await notesOf(store, claims, group, noted, known),
            });
          }
          return rows;
        });
        meetings.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || (a.id < b.id ? -1 : 1));
        return {
          chosen: chosen.length,
          noted: noted.length,
          unread,
          meetings: meetings.slice(0, YOUR_MEETINGS_MAX),
          problem: failed === chosen.length ? NOT_READ : null,
        };
      });
    },

    send: (home, slug, { id, there }, by) =>
      refusing(async () => {
        const document = await documentOf(home, slug);
        const { your_calendars: shown, notes_calendars: noted } = meetingsOf(document);
        const { group, blocked } = await find(home, slug, id, document, [...new Set([...shown, ...noted])]);
        return withReceptionistFile(home, slug, async (store) => {
          const rules = joinRulesOf(document, deps.kinds, await joinFactsOf(home, document));
          const sent = await store.transaction(async (tx) => {
            const meetings = createMeetingStore(tx, now);
            const known = await storedFor(meetings, group, await planned(meetings, new Date(now()).toISOString()));
            if (known !== undefined && there !== undefined) await noteOperatorAnswer(tx, known.id, there);
            if (known !== undefined && COMING.includes(known.state)) {
              // Planned some other way: from now on it is known to be on this calendar too.
              if (!(await isForNotes(tx, known.id))) {
                await markSent(tx, known.id, (group[0] as Copy).calendar, now());
              }
              return { id: known.id, state: known.state, changed: false };
            }
            refuseOver(known);
            if (blocked !== null) throw new MeetingRefusal(blocked);
            const ways = usableWays(document, deps.kinds, group[0]?.platform);
            const own = known && group.find(({ key }) => key === keyOf(known.eventUid, known.originalStart));
            if (known?.state === 'held' && own === undefined) {
              // Invited under another name of the same meeting: letting that one in is sending for it.
              const way = { platform: known.platform, ...(await meetings.target(known.id)) };
              const times = { startsAt: Date.parse(known.startsAt), endsAt: Date.parse(known.endsAt) };
              assertJoinable({ ...times, way }, document, ways, await meetings.day(known), now());
              await meetings.move(known.id, 'scheduled', { reason: 'operator' });
              await markSent(tx, known.id, (group[0] as Copy).calendar, now());
              await auditMeeting(tx, store.receptionistId, 'send', known.id, by);
              return { id: known.id, state: 'scheduled' as const, changed: true };
            }
            const copy = own ?? (group[0] as Copy);
            // Before it is decided: one that was taken back stays out until it is sent for again.
            if (known !== undefined && own !== undefined) await markSent(tx, known.id, copy.calendar, now());
            const { occurrence } = occurrenceOf(copy.event, rules, true);
            const put = await meetings.put(occurrence, (day) => {
              const way = { platform: occurrence.platform, ...occurrence.target };
              const times = { startsAt: Date.parse(occurrence.startsAt), endsAt: Date.parse(occurrence.endsAt) };
              assertJoinable({ ...times, way }, document, ways, day, now());
              // It waits until the operator lets it take the last call of the phone account (PANT-4256).
              if (rules.takesLastCall(way)) return { act: 'hold', reason: 'no_line_free' };
              return { act: 'join', reason: 'operator' };
            });
            if (put.state !== 'scheduled' && put.state !== 'held') {
              throw new MeetingRefusal('The meeting cannot be joined: it is over, or it started too long ago.');
            }
            await markSent(tx, put.id, copy.calendar, now());
            if (there !== undefined) await noteOperatorAnswer(tx, put.id, there);
            await auditMeeting(tx, store.receptionistId, 'send', put.id, by);
            return { id: put.id, state: put.state, changed: true };
          });
          // The one of several assistants that goes; without a pick the receptionist's default one does.
          if (sent.changed) await pickMeetingAssistant(home, slug, store, sent.id).catch(() => undefined);
          return { ok: true as const, ...sent };
        });
      }),

    noteInstead: (home, slug, { id, there }, by) =>
      refusing(async () => {
        const document = await documentOf(home, slug);
        const { your_calendars: shown, notes_calendars: noted } = meetingsOf(document);
        const { group, blocked } = await find(home, slug, id, document, [...new Set([...shown, ...noted])]);
        const theirs = group.filter(({ calendar }) => noted.includes(calendar));
        const answer = theirs.length === 0 ? 'off' : notesAnswer(theirs);
        const yes = yesOf(theirs);
        if (answer !== 'yes' || yes === undefined) {
          throw new MeetingRefusal(NOT_FOR_NOTES[answer === 'yes' ? 'unknown' : answer]);
        }
        if (blocked !== null) throw new MeetingRefusal(blocked);
        const rules = joinRulesOf(document, deps.kinds, await joinFactsOf(home, document));
        return withFileAndClaims(home, slug, async (store, claims) => {
          const taken = await store.transaction(async (tx) => {
            const meetings = createMeetingStore(tx, now);
            const known = await storedFor(meetings, group, await planned(meetings, new Date(now()).toISOString()));
            if (known !== undefined && there !== undefined) await noteOperatorAnswer(tx, known.id, there);
            if (known !== undefined && COMING.includes(known.state)) {
              return { id: known.id, state: known.state, changed: false };
            }
            refuseOver(known);
            const own = known && theirs.find(({ key }) => key === keyOf(known.eventUid, known.originalStart));
            const copy = own ?? yes;
            const { occurrence, invitation } = occurrenceOf(copy.event, rules, true);
            const { startsAt, endsAt } = occurrence;
            const mine = own === undefined ? {} : { id: (known as StoredMeeting).id };
            await makeRoom(tx, meetings, { ...mine, startsAt, endsAt, wayIn: invitation.wayIn }, rules);
            const mark = { calendar: copy.calendar, claims: claimsOf(group) };
            if (known !== undefined) await clearWithdrawn(tx, known.id);
            if (mine.id !== undefined) await markNotes(tx, mine.id, mark, now());
            const put = await meetings.put(
              occurrence,
              () =>
                rules.takesLastCall({ platform: occurrence.platform, ...occurrence.target })
                  ? { act: 'hold', reason: 'no_line_free' }
                  : { act: 'join', reason: 'operator' },
              (inner, added) => markNotes(inner, added, mark, now()),
            );
            if (put.state !== 'scheduled' && put.state !== 'held') {
              throw new MeetingRefusal('The meeting cannot be joined: it is over, or it started too long ago.');
            }
            await auditMeeting(tx, store.receptionistId, 'send', put.id, by);
            if (there !== undefined) await noteOperatorAnswer(tx, put.id, there);
            // Last, so that nothing else can refuse: the operator's "Not this one" is taken back here.
            const claim = await claims.claim(store.receptionistId, mark.claims, endsAt, true);
            if (claim === 'other') {
              throw new MeetingRefusal(
                'Another of your receptionists takes notes in this meeting. Press "Not this one" there first.',
              );
            }
            return { id: put.id, state: put.state, changed: true };
          });
          if (taken.changed) await pickMeetingAssistant(home, slug, store, taken.id).catch(() => undefined);
          return { ok: true as const, ...taken };
        });
      }),

    async joinsMore(home, slug, { calendars, perDay }) {
      const { notes_calendars: before, max_joins_per_day: now } = meetingsOf(await documentOf(home, slug));
      return widensNotes({ calendars: before, perDay: now }, { calendars, perDay: perDay ?? now });
    },

    async takeNotes(home, slug, { calendars, perDay }, by) {
      const document = await documentOf(home, slug);
      const { notes_calendars: before } = meetingsOf(document);
      const added = calendars.filter((id) => !before.includes(id));
      if (added.length > 0) {
        if (!joinRulesOf(document, deps.kinds).notesPossible) {
          return {
            ok: false,
            reason:
              'This receptionist has no way into a meeting it could take notes in yet, so nothing changed. Set one up under Meetings first.',
          };
        }
        const listed = await withCalendar(home, slug, async (_reader, others) =>
          others?.list(AbortSignal.timeout(READ_LIMIT_MS)).catch(() => undefined),
        );
        if (listed === undefined) {
          return {
            ok: false,
            reason: 'Your calendars could not be read just now, so nothing changed. Try again in a minute.',
          };
        }
        if (!added.every((id) => listed.some((one) => one.id === id && one.owned === true))) {
          return {
            ok: false,
            reason:
              'Notes can only be taken for a calendar of your own, because only there Cardea sees what you answered. Nothing changed.',
          };
        }
      }
      const saved = await deps.settings.setNotesCalendars(
        home,
        { slug, calendars, ...(perDay === undefined ? {} : { perDay }) },
        by,
      );
      if (!saved.ok) return saved;
      if (before.some((id) => !calendars.includes(id))) {
        // Not left to the next look at the calendar: a meeting could begin before it.
        await withFileAndClaims(home, slug, async (store, claims) => {
          const from = new Date(now()).toISOString();
          for (const mark of await notesMarks(store, from)) {
            if (calendars.includes(mark.calendar) || OVER.includes(mark.state) || mark.state === 'joining') continue;
            if (mark.state !== 'in_meeting') await store.transaction((tx) => dropNotes(tx, mark.meetingId, now));
          }
          const kept = (await notesMarks(store, from)).filter(({ state }) => CLAIMS_KEPT.includes(state));
          await claims.release(
            store.receptionistId,
            kept.flatMap((mark) => mark.claims),
            now(),
          );
        });
      }
      return { ok: true, changed: saved.changed };
    },

    unsend: (home, slug, id, by) =>
      refusing(() =>
        withFileAndClaims(home, slug, (store, claims) =>
          store.transaction(async (tx) => {
            const meetings = createMeetingStore(tx, now);
            const meeting = await meetings.get(id);
            if (meeting === undefined) throw new MeetingRefusal('There is no such meeting for this receptionist.');
            const { state } = meeting;
            if (state === 'cancelled' && (await isWithdrawn(tx, id))) return { ok: true, id, state, changed: false };
            if (state === 'joining' || state === 'in_meeting') {
              throw new MeetingRefusal('It is in the meeting already. Have it leave the meeting instead.');
            }
            const mark = (await notesMarks(tx, new Date(now()).toISOString())).find((one) => one.meetingId === id);
            // One it would take notes in if it had the time can be left out for good.
            if (state !== 'held' && state !== 'scheduled' && !(state === 'skipped' && mark !== undefined)) {
              throw new MeetingRefusal('It is not going to this meeting, so there is nothing to take back.');
            }
            await markWithdrawn(tx, id, now());
            const back = await meetings.move(id, 'cancelled', { reason: 'operator' });
            await auditMeeting(tx, store.receptionistId, 'unsend', id, by);
            // None of the other receptionists takes notes in it either.
            if (mark !== undefined) await claims.leaveOut(store.receptionistId, mark.claims, mark.endsAt);
            return { ok: true, id, state: back.state, changed: true };
          }),
        ),
      ),

    async choose(home, slug, { show, busy }, { approvalId, ...by }) {
      const stored = readCalendarPolicy(home, slug)?.policy;
      const before = stored?.busy_calendars ?? [];
      const busyChanges =
        busy !== undefined && !(busy.length === before.length && busy.every((id) => before.includes(id)));
      if (busyChanges && busy.length > 0) {
        // A calendar whose times cannot be read would leave no time to offer at all: it is refused here instead.
        const window = { from: new Date(now()).toISOString(), to: new Date(now() + DAY_MS).toISOString() };
        const readable = await withCalendar(home, slug, async (reader) => {
          const answer = await reader?.busy?.(window, AbortSignal.timeout(READ_LIMIT_MS), { calendars: busy });
          return answer?.complete === true;
        }).catch(() => false);
        if (!readable) {
          return {
            ok: false,
            reason: `Cardea could not read when you are busy on those calendars, so nothing changed. ${RECONNECT}`,
          };
        }
      }
      const saved = await deps.settings.setYourCalendars(home, { slug, calendars: show }, by);
      if (!saved.ok) return saved;
      if (busyChanges) {
        const policy =
          stored ??
          CalendarPolicySchema.parse({
            version: 1,
            time_zone: bookingOf(await documentOf(home, slug)).time_zone,
            booking_tiers: { outsiders: {} },
          });
        writeCalendarPolicy(
          home,
          slug,
          { ...policy, busy_calendars: [...busy] },
          { now: new Date(now()), ...(approvalId === undefined ? {} : { approvalId }) },
        );
      }
      return { ok: true, changed: saved.changed || busyChanges };
    },
  };
}
