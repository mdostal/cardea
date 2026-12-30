// One receptionist's calendar loop in the running service (j3-invite-auto-join): it reads the calendar
// when a read is due, and settles the meetings whose time has come. A receptionist has its own loop over
// its own calendar, file and joiners (D10). It needs no public address and no operator: choosing a
// calendar is what turns it on, and settings are read again every time.
import { pickMeetingAssistant } from '../assistants/meeting.js';
import { openBookingStore } from '../booking/index.js';
import { bookedEventsOf, withBookedEvents } from '../calendar/with-booked.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import { CalendarReadError, type CalendarReader, type CalendarWindow } from '../contracts/calendar.js';
import { otherCalendarsOf } from '../contracts/other-calendars.js';
import type { ConversationEventBus } from '../events/bus.js';
import type { HomePath } from '../home/resolve.js';
import type { JoinerKinds } from '../meetings/joiners.js';
import { takeUntold, type Uncovered } from '../meetings/notes-marks.js';
import { createNotesSync } from '../meetings/notes-sync.js';
import { type Asked, takeAsked } from '../meetings/phone-line.js';
import { joinRulesOf } from '../meetings/rules.js';
import type { MeetingRunnerClock } from '../meetings/runner.js';
import { createMeetingScheduler } from '../meetings/scheduler.js';
import { follow, isSent, sentFor } from '../meetings/sent-for.js';
import { meetingPublisher } from '../meetings/state-events.js';
import { createMeetingStore, type MeetingTarget, type StoredMeeting } from '../meetings/store.js';
import { createCalendarSync, type SyncOutcome } from '../meetings/sync.js';
import { readSyncState, writeSyncState } from '../meetings/sync-state.js';
import { openInstalledRegistry } from '../settings/install.js';
import { bookingOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { applyBookingAssignment } from '../value/suggest.js';
import type { HomeRuntime } from './adapters.js';
import { callsAtOnceOf } from './calls-at-once.js';
import type { ReadyGate } from './meeting-readiness.js';

/** How often the loop looks at its meetings. Reading the calendar has its own interval. */
export const WATCH_EVERY_MS = 5_000;

export interface MeetingWatchDeps {
  home: HomePath;
  slug: Slug;
  runtime(): HomeRuntime;
  kinds: JoinerKinds;
  bus: Pick<ConversationEventBus, 'publishMeeting'>;
  clock: MeetingRunnerClock;
  warn(error: unknown, message: string): void;
  /** Looks at whether the receptionist is ready before it is sent in (PANT-3284). */
  ready?: ReadyGate['before'];
  /** Tells the operator which of their meetings nobody takes notes in (PANT-4248). It never throws. */
  uncovered?(meetings: readonly Uncovered[], timeZone: string): Promise<void>;
  /** Tells them which meetings wait for their yes to the phone account's last call (PANT-4256). It never throws. */
  asksForLine?(meetings: readonly Asked[], timeZone: string): Promise<void>;
  /** Walks into a meeting the loop moved to `joining`. */
  join(meeting: StoredMeeting, target: MeetingTarget): void;
  /** A meeting is due, and the receptionist is still in another. */
  waits?(meeting: StoredMeeting): void;
}

export interface MeetingWatch {
  /** Reads the calendar now. */
  sync(): Promise<SyncOutcome>;
  /** Ends a read under way and the loop; nothing is joined afterwards. A second call waits for the first. */
  stop(): Promise<void>;
}

export async function openMeetingWatch(deps: MeetingWatchDeps): Promise<MeetingWatch> {
  const { home, slug, clock, warn } = deps;
  const { store, close } = await openReceptionistFile(home, slug);
  const now = () => clock.now();
  const meetings = createMeetingStore(store, now);
  const publish = meetingPublisher(slug, deps.bus);
  const rules = async () => {
    const { document } = await readSettings(store);
    return joinRulesOf(document, deps.kinds, await callsAtOnceOf(home, document));
  };
  let stopping: Promise<void> | undefined;

  const bookings = await openBookingStore(store);

  /**
   * The booking adapter's events (PANT-3220), when it offers them. A booking adapter that cannot be
   * opened takes nothing from the calendar read: it is said, and the calendar is read without it.
   */
  const bookedEvents = async () => {
    const { choose, resolver } = deps.runtime();
    if ((await choose(slug, BOOKING_CAPABILITY)) === null) return undefined;
    const booking = await resolver
      .get(slug, BOOKING_CAPABILITY)
      .catch((error: unknown) => ({ ok: false, error }) as const);
    if (!booking.ok) {
      warn('error' in booking ? booking.error : new Error(booking.reason), 'the booked meetings were not read');
      return undefined;
    }
    return bookedEventsOf(booking.instance as BookingAdapter);
  };

  /** Reads one of the operator's own calendars. */
  const readOther = async (calendar: string, window: CalendarWindow, signal: AbortSignal) => {
    const adapter = await deps.runtime().resolver.get(slug, 'calendar');
    const others = adapter.ok ? otherCalendarsOf(adapter.instance) : undefined;
    if (others === undefined) throw new CalendarReadError('missing_secret');
    return others.read(calendar, window, signal);
  };

  // A role with several assistants picks the meeting's one as it is booked (PANT-3387); the person who booked
  // it meets the assistant they met before.
  const added = async (meeting: StoredMeeting, bookedEvent: string | undefined): Promise<void> => {
    const contactId = bookedEvent === undefined ? undefined : await bookings.contactOfBookedEvent(bookedEvent);
    await pickMeetingAssistant(home, slug, store, meeting.id, contactId === undefined ? {} : { contactId });
    // An assignment the operator confirmed for the booking (s21-suggest-confirm) names the meeting's assistant.
    if (bookedEvent !== undefined) await applyBookingAssignment(home, slug, store, bookedEvent);
  };

  const earlier = await readSyncState(store);
  const sync = createCalendarSync({
    async reader() {
      const { choose, resolver } = deps.runtime();
      let own: CalendarReader | undefined;
      if ((await choose(slug, 'calendar')) !== null) {
        const calendar = await resolver.get(slug, 'calendar');
        if (!calendar.ok) throw new Error(calendar.reason);
        own = calendar.instance as CalendarReader;
      }
      // Booked means joined: the calendar the booking adapter books on is read too, when it is another one.
      return withBookedEvents(own, await bookedEvents());
    },
    // The meetings the operator sent an assistant to from their own calendars (PANT-3758): only those are followed.
    sent: {
      list: (from) => sentFor(store, from),
      has: (id) => isSent(store, id),
      follow: (one, originalStart) => follow(store, one, originalStart, now()),
      read: readOther,
    },
    // The operator's own meetings it takes notes in (PANT-4248), and who of the install goes to which.
    notes: createNotesSync({
      store,
      receptionistId: store.receptionistId,
      read: readOther,
      async claims(run) {
        const registry = await openInstalledRegistry(home);
        try {
          return await run(registry.noteClaims);
        } finally {
          await registry.close();
        }
      },
      added: (meeting) =>
        added(meeting, undefined).catch((error: unknown) =>
          warn(error, 'the assistant of a new meeting was not picked'),
        ),
      now,
    }),
    receptionist: slug,
    booked: () => bookings.bookedEventIds(),
    added,
    warn,
    store: meetings,
    rules,
    publish,
    ...(earlier === undefined ? {} : { earlier }),
    report: (state) => writeSyncState(store, state),
    now,
  });
  const scheduler = createMeetingScheduler({
    store: meetings,
    rules,
    publish,
    ...(deps.ready === undefined ? {} : { ready: deps.ready }),
    join(meeting, target) {
      deps.join(meeting, target);
    },
    ...(deps.waits === undefined ? {} : { waits: deps.waits }),
    now,
  });

  const reading = () => sync.run().catch((error: unknown) => warn(error, 'what the calendar holds was not stored'));
  let first = true;
  const beat = async (): Promise<void> => {
    if (first) {
      // What was moved or cancelled while Cardea was not running counts before anything is joined late.
      first = false;
      await reading();
    }
    if (stopping !== undefined) return;
    const { settings } = await rules();
    // Not waited for: a slow calendar delays no join.
    if (sync.due(settings.sync_minutes * 60_000, await scheduler.freshSince())) void reading();
    await scheduler.look();
    if (deps.uncovered !== undefined) {
      const untold = await takeUntold(store, now());
      if (untold.length > 0) {
        await deps.uncovered(untold, bookingOf((await readSettings(store)).document).time_zone);
      }
    }
    if (deps.asksForLine !== undefined) {
      const asked = await takeAsked(store, now());
      if (asked.length > 0) {
        await deps.asksForLine(asked, bookingOf((await readSettings(store)).document).time_zone);
      }
    }
  };
  let beating: Promise<void> | undefined;
  const tick = (): void => {
    beating ??= beat()
      .catch((error: unknown) => warn(error, 'the meetings that are due could not be looked at'))
      .finally(() => {
        beating = undefined;
      });
  };
  const timer = clock.setInterval(tick, WATCH_EVERY_MS);
  tick();

  return {
    sync: () => sync.run(),
    stop() {
      stopping ??= (async () => {
        clock.clearInterval(timer);
        await sync.stop();
        await beating;
        await close();
      })();
      return stopping;
    },
  };
}
