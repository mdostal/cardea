// The whole receptionist around one calendar (J3-08 tests): `cardea init`, a joiner, a calendar and the
// service `cardea start` runs, on a clock a test moves. Nothing reaches a network: the calendar is in
// memory or a loopback feed, and the meeting is scripted.
import type { AdapterDescriptor } from '@cardea/conversation';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/fetch.js';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import type { MeetingStateEvent } from '../../src/events/types.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { meetingsHome, person } from '../operations/meetings-home.js';
import { slug as toSlug } from '../store/fixtures.js';
import {
  CALENDAR_DOUBLE,
  type CalendarDouble,
  calendarDouble,
  DESK,
  HOST,
  WAY_IN,
} from '../support/calendar-double.js';
import { buildIcs, startFakeCalendarServer } from '../support/fake-calendar.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';
import { scriptedPrompter } from '../wizard/support.js';
import { meetingClock, settle } from './rig.js';
import { MINUTE } from './store-rig.js';

/** One look of the loop. */
const BEAT = 5_000;

export interface CalendarHomeOptions {
  booking?: AdapterDescriptor<string>;
  /** What the booking adapter is set up with (PANT-3220: `booking.google` needs its client and calendar). */
  bookingSettings?: Record<string, unknown>;
  calendar?: CalendarDouble;
  /** How the feed adapter reaches its fake server; then no calendar is chosen here. */
  calendarFetch?: FetchLike;
  /** More adapters in the registry, such as a text channel that hears the notices. */
  adapters?: readonly AdapterDescriptor<string>[];
  /** The way in by link can record the audio of a meeting. */
  linkRecords?: boolean;
  /** The way in by link hands over the sound of the meeting (PANT-4250). */
  linkSound?: boolean;
  /** The ways in of this build are there too, such as a Plivo line. */
  realJoiners?: boolean;
}

export async function calendarHome(opts: CalendarHomeOptions = {}) {
  const began = Math.floor(Date.now() / MINUTE) * MINUTE;
  const clock = meetingClock(began);
  const calendar = opts.calendar ?? calendarDouble();
  const h = await meetingsHome({
    meetingsClock: clock,
    adapters: [calendar.adapter, ...(opts.booking ? [opts.booking] : []), ...(opts.adapters ?? [])],
    linkRecords: opts.linkRecords === true,
    linkSound: opts.linkSound === true,
    realJoiners: opts.realJoiners === true,
    ...(opts.calendarFetch === undefined ? {} : { calendarFetch: opts.calendarFetch }),
  });
  const set = (key: string, value: string, name = SLUG) => h.must(['settings', 'set', name, key, value], person);
  const choose = async (name = SLUG, adapter: string | null = CALENDAR_DOUBLE) => {
    const made = await h.services.setAdapter(
      h.home,
      { slug: toSlug(name), capability: 'calendar', adapter },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    if (!made.ok) throw new Error(made.reason);
  };
  const trust = async (name = SLUG) => {
    await set('meetings.invite_address', DESK, name);
    await set('meetings.trusted_organisers.add', HOST, name);
  };
  await h.addJoiner();
  if (opts.booking) {
    const result = await h.services.setAdapter(
      h.home,
      {
        slug: toSlug(SLUG),
        capability: 'booking',
        adapter: opts.booking.id,
        ...(opts.bookingSettings === undefined ? {} : { settings: opts.bookingSettings }),
      },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    if (!result.ok) throw new Error(result.reason);
  }
  await trust();
  if (opts.calendarFetch === undefined) await choose();

  const events: MeetingStateEvent[] = [];
  /** Lets everything that is under way come to rest; the clock stands still. */
  const quiet = async () => {
    for (let i = 0; i < 4; i += 1) {
      await settle(10);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  return Object.assign(h, {
    clock,
    calendar,
    events,
    set,
    choose,
    trust,
    quiet,
    /** When the rig's clock began, in ms. */
    began,
    /** A moment so many minutes after that. */
    in: (minutes: number) => began + minutes * MINUTE,
    /** Starts the service and follows the meetings of `studio`. */
    async open() {
      const service = await h.start();
      h.started.at(-1)?.events.bus.subscribeMeetings({ scopeId: SLUG }, (event) => void events.push(event));
      await quiet();
      return service;
    },
    /** Time goes by; the loop has looked at the last moment of it when this resolves. */
    async pass(ms: number) {
      clock.elapse(Math.max(0, ms - BEAT));
      await quiet();
      clock.elapse(Math.min(ms, BEAT));
      await quiet();
    },
    media: () => h.link.media.at(-1) as ScriptedTextMedia,
    published: () => events.map(({ data }) => [data.state, data.reason]),
  });
}
/** A secret address; the marker shows where it turns up. */
export const FEED = 'https://calendar.example.com/private-MARKER-FEED-51c2/basic.ics';

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');

export interface FeedEvent {
  start: number;
  /** Lines of their own in place of the plain ones: the property, then its value. */
  lines?: Readonly<Record<string, string>>;
}

/** One invitation from the trusted organiser to the receptionist, as a calendar writes it. */
export function feedEvent({ start, lines = {} }: FeedEvent): string {
  const given = {
    SUMMARY: 'Example planning',
    LOCATION: WAY_IN,
    ORGANIZER: `:mailto:${HOST}`,
    ATTENDEE: `:mailto:${DESK}`,
    ...lines,
  };
  return [
    'BEGIN:VEVENT',
    'UID:event-0001@example.com',
    `DTSTAMP:${stamp(start - 60 * MINUTE)}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(start + 30 * MINUTE)}`,
    ...Object.entries(given).map(
      ([name, value]) => `${name}${value.startsWith(':') || value.startsWith(';') ? '' : ':'}${value}`,
    ),
    'END:VEVENT',
  ].join('\r\n');
}

/**
 * The same home with a real iCalendar feed, served on this machine and chosen in the setup wizard.
 * `other` answers what is asked of any other address; without it that is an error.
 */
export async function feedHome(other?: FetchLike) {
  const feed = await startFakeCalendarServer();
  const h = await calendarHome({
    calendarFetch: (url, init) => {
      if (String(url) !== FEED) {
        if (other !== undefined) return other(url, init);
        throw new Error('the feed was asked for at another address');
      }
      return feed.fetchImpl(feed.url, init);
    },
  });
  /** A person goes through `cardea settings wizard studio calendar`, typing `replies`. */
  const wizard = async (replies: Record<string, string | boolean>) => {
    const prompter = scriptedPrompter(replies);
    const run = await h.run(['settings', 'wizard', SLUG, 'calendar'], {
      isTerminal: true,
      collect: (answers, scope) =>
        collectAnswers({ registry: h.registry, prompter, answers, ...(scope === undefined ? {} : { scope }) }),
    });
    if (run.err !== '') throw new Error(run.err);
  };
  await wizard({ 'adapters.calendar': CALENDAR_ICS_FEED_ID, [`${CALENDAR_ICS_FEED_ID}.FEED_URL`]: FEED });
  const { close } = h;
  return Object.assign(h, {
    wizard,
    /** What the calendar holds from now on. */
    serve: (...events: FeedEvent[]) => feed.setBehavior({ body: buildIcs(events.map(feedEvent)) }),
    async close() {
      await close();
      await feed.close();
    },
  });
}
export type FeedHome = Awaited<ReturnType<typeof feedHome>>;

export type CalendarHome = Awaited<ReturnType<typeof calendarHome>>;
