// One receptionist's calendar sync and scheduler over a real store, a calendar in memory, and a clock a
// test sets by hand (J3-08 tests). A join is only written down here; the whole way into a meeting is in
// test/e2e/meeting-headline.test.ts.
import type { CalendarReader } from '../../src/contracts/calendar.js';
import { createEventBus } from '../../src/events/bus.js';
import type { MeetingStateEvent } from '../../src/events/types.js';
import { joinRulesOf } from '../../src/meetings/rules.js';
import { createMeetingScheduler, type MeetingSchedulerDeps } from '../../src/meetings/scheduler.js';
import { meetingPublisher } from '../../src/meetings/state-events.js';
import { createMeetingStore, type StoredMeeting } from '../../src/meetings/store.js';
import { type CalendarSyncDeps, createCalendarSync, SYNC_MIN_INTERVAL_MS } from '../../src/meetings/sync.js';
import { readSyncState, writeSyncState } from '../../src/meetings/sync-state.js';
import { defaultSettings } from '../../src/settings/presets.js';
import type { SettingsDocument } from '../../src/settings/schema.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import { calendarDouble, DESK, HOST } from '../support/calendar-double.js';
import { MINUTE, meetingStore, NOON } from './store-rig.js';

export const JOINER = 'channel.test-meet';

export interface InviteRigOptions {
  meetings?: SettingsDocument['meetings'];
  /** The file of another rig: a second process beside it. */
  db?: ReceptionistStore;
  calendar?: ReturnType<typeof calendarDouble>;
  start?: number;
  /** Read in place of the calendar double (PANT-3220: the calendar and the booking calendar together). */
  reader?: CalendarReader;
  /** The receptionist the sync runs for, and the events its own booking store holds as booked. */
  receptionist?: string;
  booked?: () => Promise<ReadonlySet<string>>;
  /** The readiness check before a join (PANT-3284). */
  ready?: MeetingSchedulerDeps['ready'];
  /** Told of each meeting the sync stores (PANT-3387). */
  added?: CalendarSyncDeps['added'];
}

export async function inviteRig(opts: InviteRigOptions = {}) {
  let time = opts.start ?? NOON;
  const now = () => time;
  const own = opts.db === undefined ? await meetingStore(now) : undefined;
  const db = (opts.db ?? own?.db) as ReceptionistStore;
  const store = createMeetingStore(db, now);
  const calendar = opts.calendar ?? calendarDouble();
  let meetings: SettingsDocument['meetings'] = {
    auto_join: 'trusted_organisers',
    invite_address: DESK,
    trusted_organisers: [HOST],
    joiners: [{ id: JOINER, settings: {} }],
    ...opts.meetings,
  };
  const rules = async () =>
    joinRulesOf({ ...defaultSettings(), meetings }, (id) => (id === JOINER ? 'browser' : undefined));
  const bus = createEventBus({ clock: { now } });
  const events: MeetingStateEvent[] = [];
  bus.subscribeMeetings({ scopeId: 'studio' }, (event) => void events.push(event));
  const publish = meetingPublisher('studio', bus);
  const joins: StoredMeeting[] = [];
  const sync = createCalendarSync({
    reader: async () => opts.reader ?? calendar.reader,
    ...(opts.receptionist === undefined ? {} : { receptionist: opts.receptionist }),
    ...(opts.booked === undefined ? {} : { booked: opts.booked }),
    ...(opts.added === undefined ? {} : { added: opts.added }),
    store,
    rules,
    publish,
    report: (state) => writeSyncState(db, state),
    now,
  });
  const scheduler = createMeetingScheduler({
    store,
    rules,
    publish,
    ...(opts.ready === undefined ? {} : { ready: opts.ready }),
    join: (meeting) => void joins.push(meeting),
    now,
  });

  return {
    db,
    /** Another connection to the rig's file. */
    again: () => own?.again() as Promise<ReceptionistStore>,
    store,
    calendar,
    sync,
    scheduler,
    events,
    joins,
    now,
    /** Sets the clock, in minutes after the rig's noon. */
    at(minutes: number) {
      time = NOON + minutes * MINUTE;
    },
    set(change: SettingsDocument['meetings']) {
      meetings = { ...meetings, ...change };
    },
    /** A read of its own, whatever was read a moment ago. */
    async read() {
      time += SYNC_MIN_INTERVAL_MS;
      return sync.run();
    },
    look: () => scheduler.look(),
    async all() {
      return (await store.list(100)).reverse();
    },
    async states() {
      return (await store.list(100)).reverse().map(({ state, reason }) => [state, reason]);
    },
    published: () => events.map(({ data }) => [data.state, data.reason]),
    syncState: () => readSyncState(db),
  };
}
