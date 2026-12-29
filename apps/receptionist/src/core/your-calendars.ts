// The operator's own calendars on the Meetings page (PANT-3758): which ones are shown, the coming meetings on
// them, and sending an assistant to one. The meetings are read live each time and nothing of them is stored until
// the operator sends for one; then that one is planned as an invitation is, and the calendar sync follows it.
//
// - Names, titles and organisers are the operator's private data: they leave only through operations that need
//   `read_sensitive`, marked as outside text. No prompt, caller or log is given any of it.
// - A calendar is only ever read here. What a caller learns of one that counts as busy is that a time is not free.
import { createHash } from 'node:crypto';
import type { Registry } from '@cardea/conversation';
import { pickMeetingAssistant } from '../assistants/meeting.js';
import {
  type CalendarEvent,
  type CalendarOption,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../contracts/calendar.js';
import type { MeetingPlatform } from '../contracts/meeting.js';
import { CalendarListNotAllowedError, type OtherCalendars, otherCalendarsOf } from '../contracts/other-calendars.js';
import type { HomePath } from '../home/resolve.js';
import { type JoinerKinds, joinerChoices, usableWays } from '../meetings/joiners.js';
import { joinRulesOf } from '../meetings/rules.js';
import { isWithdrawn, markSent, markWithdrawn } from '../meetings/sent-for.js';
import { createMeetingStore, type MeetingStore, type StoredMeeting } from '../meetings/store.js';
import { keyOf, occurrenceOf, SYNC_WINDOW_MS, uidOf } from '../meetings/sync.js';
import { PLATFORM_NAMES } from '../meetings/ways.js';
import type { ChangeBy, MeetingActionResult, YourCalendarSettings } from '../operations/types.js';
import { CalendarPolicySchema } from '../policy/schema.js';
import { readCalendarPolicy, writeCalendarPolicy } from '../policy/store.js';
import { bookingOf, meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import type { HomeRuntime } from './adapters.js';
import { withJoinerCheck } from './meetings.js';
import { assertJoinable, auditMeeting, MeetingRefusal, withReceptionistFile } from './meetings-access.js';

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
}

export interface YourCalendars {
  calendars(home: HomePath, slug: Slug): Promise<{ calendars: YourCalendar[]; problem: CalendarsProblem | null }>;
  /** The coming meetings with a video link, each once however many calendars it is on. */
  meetings(
    home: HomePath,
    slug: Slug,
  ): Promise<{ chosen: number; unread: number; meetings: YourMeeting[]; problem: CalendarsProblem | null }>;
  /** Sends the receptionist's assistant to one of them. Asking again changes nothing. */
  send(home: HomePath, slug: Slug, id: string, by: ChangeBy): Promise<MeetingActionResult>;
  /** Takes it back out before it goes in; it can be sent again. `id` is the planned meeting's. */
  unsend(home: HomePath, slug: Slug, id: string, by: ChangeBy): Promise<MeetingActionResult>;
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

/** One meeting as one calendar has it. */
interface Copy {
  id: string;
  key: string;
  calendar: string;
  event: CalendarEvent;
  link: string;
  platform: MeetingPlatform;
  /** The invitation has a number the receptionist may call. */
  dialIn: boolean;
}

const idOf = (key: string): string => createHash('sha256').update(key).digest('base64url').slice(0, 32);

/** The same meeting is one group: the same event, or the same link at the same time. */
function grouped(copies: readonly Copy[]): Copy[][] {
  let groups: Copy[][] = [];
  const same = (a: Copy, b: Copy) => a.key === b.key || (a.link === b.link && a.event.start === b.event.start);
  for (const copy of copies) {
    // One copy can join two groups that were apart until now.
    const mine = groups.filter((group) => group.some((other) => same(copy, other)));
    groups = [...groups.filter((group) => !mine.includes(group)), [...mine.flat(), copy]];
  }
  return groups;
}

/** The states in which it is going in, or is in. */
const COMING: readonly StoredMeeting['state'][] = ['scheduled', 'joining', 'in_meeting'];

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
      for (const { event } of answer.value.events) {
        if (event.status === 'cancelled' || Date.parse(event.end) <= from) continue;
        const { target, platform } = occurrenceOf(event, rules).occurrence;
        if (target.link === undefined) continue;
        const key = keyOf(uidOf(event), event.originalStart);
        copies.push({
          id: idOf(key),
          key,
          calendar: chosen[index] as string,
          event,
          link: target.link,
          platform,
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
    const byLink = joinerChoices(document, deps.kinds).filter(({ kind }) => kind !== 'dial_in');
    const { dialIn } = usableWays(document, deps.kinds);
    const asked = new Set(copies.filter((copy) => !(copy.dialIn && dialIn)).map(({ platform }) => platform));
    asked.delete('google_meet');
    const blocked = new Map<MeetingPlatform, string>();
    if (asked.size === 0) return blocked;
    const reached = new Set<MeetingPlatform>();
    for (const { id, settings } of byLink) {
      const adapter = deps.registry.get(id);
      if (adapter === undefined) continue;
      const reaches = async (platform: MeetingPlatform) => {
        const answer = await withJoinerCheck(runtime, { slug, adapter, settings }, async (joiner) =>
          joiner.reaches === undefined ? true : joiner.reaches(platform),
        );
        return answer ?? true;
      };
      // One that cannot even be opened is for its own check to report, not a reason to refuse here.
      for (const platform of asked) if (await reaches(platform).catch(() => true)) reached.add(platform);
    }
    for (const platform of asked) if (!reached.has(platform)) blocked.set(platform, cannotEnter(platform));
    return blocked;
  };

  const blockedBy = (copy: Copy, document: Parameters<typeof joinRulesOf>[0], blocked: Map<MeetingPlatform, string>) =>
    copy.dialIn && usableWays(document, deps.kinds).dialIn ? null : (blocked.get(copy.platform) ?? null);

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

  return {
    async calendars(home, slug) {
      const { your_calendars: shown } = meetingsOf(await documentOf(home, slug));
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
      const ids = [...new Set([...names.keys(), ...shown, ...busy])];
      return {
        problem,
        calendars: ids.map((id) => ({
          id,
          name: names.get(id) ?? null,
          shown: shown.includes(id),
          busy: busy.includes(id),
        })),
      };
    },

    async meetings(home, slug) {
      const document = await documentOf(home, slug);
      const { your_calendars: chosen } = meetingsOf(document);
      if (chosen.length === 0) return { chosen: 0, unread: 0, meetings: [], problem: null };
      return withCalendar(home, slug, async (_reader, others, runtime) => {
        if (others === undefined) {
          return { chosen: chosen.length, unread: chosen.length, meetings: [], problem: NOT_CONNECTED };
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
        const meetings = await withReceptionistFile(home, slug, async (store) => {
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
            });
          }
          return rows;
        });
        meetings.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || (a.id < b.id ? -1 : 1));
        return {
          chosen: chosen.length,
          unread,
          meetings: meetings.slice(0, YOUR_MEETINGS_MAX),
          problem: failed === chosen.length ? NOT_READ : null,
        };
      });
    },

    send: (home, slug, id, by) =>
      refusing(async () => {
        const document = await documentOf(home, slug);
        const { your_calendars: chosen } = meetingsOf(document);
        const { group, unread, blocked } = await withCalendar(home, slug, async (_reader, others, runtime) => {
          if (others === undefined) throw new MeetingRefusal(`${NOT_CONNECTED.says} ${NOT_CONNECTED.fix}`);
          const looked = await look(others, chosen, document);
          const group = looked.groups.find((copies) => copies.some((copy) => copy.id === id));
          const [first] = group ?? [];
          if (first === undefined) return { ...looked, group, blocked: null };
          const platforms = await blockedPlatforms(runtime, slug, document, [first]);
          return { ...looked, group, blocked: blockedBy(first, document, platforms) };
        });
        if (group === undefined) {
          throw new MeetingRefusal(
            unread > 0
              ? 'One of your calendars could not be read just now, so nobody was sent. Try again in a minute.'
              : 'That meeting is not on the calendars you chose any more, so nobody was sent.',
          );
        }
        return withReceptionistFile(home, slug, async (store) => {
          const rules = joinRulesOf(document, deps.kinds);
          const sent = await store.transaction(async (tx) => {
            const meetings = createMeetingStore(tx, now);
            const known = await storedFor(meetings, group, await planned(meetings, new Date(now()).toISOString()));
            if (known !== undefined && COMING.includes(known.state)) {
              return { id: known.id, state: known.state, changed: false };
            }
            if (known?.state === 'declined') {
              throw new MeetingRefusal(
                'You declined this meeting before, and that cannot be taken back. When it begins, join it by its link.',
              );
            }
            if (known?.state === 'ended' || known?.state === 'failed') {
              throw new MeetingRefusal('The assistant was already sent to this meeting, and that is over.');
            }
            if (blocked !== null) throw new MeetingRefusal(blocked);
            const ways = usableWays(document, deps.kinds);
            const own = known && group.find(({ key }) => key === keyOf(known.eventUid, known.originalStart));
            if (known?.state === 'held' && own === undefined) {
              // Invited under another name of the same meeting: letting that one in is sending for it.
              const way = { platform: known.platform, ...(await meetings.target(known.id)) };
              const times = { startsAt: Date.parse(known.startsAt), endsAt: Date.parse(known.endsAt) };
              assertJoinable({ ...times, way }, document, ways, await meetings.day(known), now());
              await meetings.move(known.id, 'scheduled', { reason: 'operator' });
              await auditMeeting(tx, store.receptionistId, 'send', known.id, by);
              return { id: known.id, state: 'scheduled' as const, changed: true };
            }
            const copy = own ?? (group[0] as Copy);
            // Before it is decided: one that was taken back stays out until it is sent for again.
            if (known !== undefined && own !== undefined) await markSent(tx, known.id, copy.calendar, now());
            const { occurrence } = occurrenceOf(copy.event, rules);
            const put = await meetings.put(occurrence, (day) => {
              const way = { platform: occurrence.platform, ...occurrence.target };
              const times = { startsAt: Date.parse(occurrence.startsAt), endsAt: Date.parse(occurrence.endsAt) };
              assertJoinable({ ...times, way }, document, ways, day, now());
              return { act: 'join', reason: 'operator' };
            });
            if (put.state !== 'scheduled') {
              throw new MeetingRefusal('The meeting cannot be joined: it is over, or it started too long ago.');
            }
            await markSent(tx, put.id, copy.calendar, now());
            await auditMeeting(tx, store.receptionistId, 'send', put.id, by);
            return { id: put.id, state: put.state, changed: true };
          });
          // The one of several assistants that goes; without a pick the receptionist's default one does.
          if (sent.changed) await pickMeetingAssistant(home, slug, store, sent.id).catch(() => undefined);
          return { ok: true as const, ...sent };
        });
      }),

    unsend: (home, slug, id, by) =>
      refusing(() =>
        withReceptionistFile(home, slug, (store) =>
          store.transaction(async (tx) => {
            const meetings = createMeetingStore(tx, now);
            const meeting = await meetings.get(id);
            if (meeting === undefined) throw new MeetingRefusal('There is no such meeting for this receptionist.');
            const { state } = meeting;
            if (state === 'cancelled' && (await isWithdrawn(tx, id))) return { ok: true, id, state, changed: false };
            if (state === 'joining' || state === 'in_meeting') {
              throw new MeetingRefusal('It is in the meeting already. Have it leave the meeting instead.');
            }
            if (state !== 'held' && state !== 'scheduled') {
              throw new MeetingRefusal('It is not going to this meeting, so there is nothing to take back.');
            }
            await markWithdrawn(tx, id, now());
            const back = await meetings.move(id, 'cancelled', { reason: 'operator' });
            await auditMeeting(tx, store.receptionistId, 'unsend', id, by);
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
