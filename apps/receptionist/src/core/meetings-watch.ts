// One receptionist's calendar loop in the running service (j3-invite-auto-join): it reads the calendar
// when a read is due, and settles the meetings whose time has come. A receptionist has its own loop over
// its own calendar, file and joiners (D10). It needs no public address and no operator: choosing a
// calendar is what turns it on, and settings are read again every time.
import type { CalendarReader } from '../contracts/calendar.js';
import type { ConversationEventBus } from '../events/bus.js';
import type { HomePath } from '../home/resolve.js';
import type { JoinerKinds } from '../meetings/joiners.js';
import { joinRulesOf } from '../meetings/rules.js';
import type { MeetingRunnerClock } from '../meetings/runner.js';
import { createMeetingScheduler } from '../meetings/scheduler.js';
import { meetingPublisher } from '../meetings/state-events.js';
import { createMeetingStore, type MeetingTarget, type StoredMeeting } from '../meetings/store.js';
import { createCalendarSync, type SyncOutcome } from '../meetings/sync.js';
import { readSyncState, writeSyncState } from '../meetings/sync-state.js';
import { readSettings } from '../settings/service.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';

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
  /** Walks into a meeting the loop moved to `joining`. */
  join(meeting: StoredMeeting, target: MeetingTarget): void;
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
  const rules = async () => joinRulesOf((await readSettings(store)).document, deps.kinds);
  let stopping: Promise<void> | undefined;

  const earlier = await readSyncState(store);
  const sync = createCalendarSync({
    async reader() {
      const { choose, resolver } = deps.runtime();
      if ((await choose(slug, 'calendar')) === null) return undefined;
      const calendar = await resolver.get(slug, 'calendar');
      if (!calendar.ok) throw new Error(calendar.reason);
      return calendar.instance as CalendarReader;
    },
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
    join(meeting, target) {
      deps.join(meeting, target);
    },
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
