// Joining and leaving meetings in the running service (j3-meetings-store-policy-ops, meetings plan 4.2,
// 4.10). A join by hand obeys the limits of the join policy: it is stored only when none stops it, then
// the runner walks in with the receptionist's own joiners, and the conversation is held by the
// receptionist's own host, guard, memory and limits, like a phone call. What it writes about one
// meeting, the meeting's states and the conversation's record, goes through one connection.
//
// One receptionist's meetings only (D10): a meeting is left by the slug it was joined under.
import { type ConversationLimits, firstNumberLimits, type Registry } from '@cardea/conversation';
import type { ConversationHost } from '../contracts/channel.js';
import type { LeaveReason } from '../contracts/meeting.js';
import type { HomePath } from '../home/resolve.js';
import { newOpaqueId } from '../log/audit.js';
import type { MeetingSource } from '../meetings/contact.js';
import { dialInCountries, type JoinerKinds, joinerChoices, openJoiners } from '../meetings/joiners.js';
import { createMeetingRunner, type MeetingRun, type MeetingRunnerClock } from '../meetings/runner.js';
import { createMeetingStore } from '../meetings/store.js';
import type { MeetingStorePort, StoredMeetingRunState } from '../meetings/store-port.js';
import { type HandWay, withinPolicy } from '../meetings/ways.js';
import type { ChangeBy, HandJoin, MeetingActionResult } from '../operations/types.js';
import { RecordingNotChosenError, recordingPolicyOf } from '../recording/index.js';
import { meetingsOf } from '../settings/schema.js';
import { type ScreeningSettingsDocument, settingsConfigSource } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import type { LiveSide } from './live-side.js';
import { assertJoinable, auditMeeting, MeetingRefusal, withReceptionistFile } from './meetings-access.js';
import { openReceptionistRuntime, type ReceptionistRuntime } from './receptionist-runtime.js';

export interface LiveMeetingsDeps {
  home: HomePath;
  registry: Registry;
  /** The service's open home, opened on first use. */
  runtime(): HomeRuntime;
  live: LiveSide;
  kinds: JoinerKinds;
  /** Receives failures, never a link, a number or anything that was said. */
  warn(slug: string, error: unknown, message: string): void;
  clock?: MeetingRunnerClock;
}

export interface LiveMeetings {
  readonly home: HomePath;
  /** Closes what a service that stopped without warning left open in these receptionists' files. */
  start(slugs: readonly Slug[]): Promise<void>;
  join(slug: Slug, wanted: HandJoin, by: ChangeBy): Promise<MeetingActionResult>;
  leave(slug: Slug, meeting: { id: string; handedOver: boolean }, by: ChangeBy): Promise<MeetingActionResult>;
  /** Leaves every meeting and resolves when each is recorded; no join starts after it was called. */
  close(): Promise<void>;
}

const processClock: MeetingRunnerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const MINUTE = 60_000;

/** A meeting's own limits (meetings plan 4.9): a call's would end every meeting early. */
export function meetingLimits(maxMinutes: number): ConversationLimits {
  return {
    ...firstNumberLimits,
    maxDurationMs: maxMinutes * MINUTE,
    maxTurns: maxMinutes * 2,
    maxSilenceMs: 5 * MINUTE,
  };
}

interface Live {
  slug: Slug;
  run: MeetingRun;
  store: ReceptionistStore;
  /** Set once somebody asked to leave. */
  leaving: boolean;
  /** The run is over, its record is written and everything opened for it is closed. */
  finished: Promise<void>;
}

const sourceOf = ({ link, dialIn }: HandWay): MeetingSource => {
  if (link !== undefined) return { manual: { link } };
  if (dialIn !== undefined) return { manual: dialIn };
  throw new MeetingRefusal('There is no link and no number to join with.');
};

export function createLiveMeetings(deps: LiveMeetingsDeps): LiveMeetings {
  const { home, registry, live } = deps;
  const clock = deps.clock ?? processClock;
  const runs = new Map<string, Live>();
  const starting = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;

  const begin = async (slug: Slug, { way: given }: HandJoin, by: ChangeBy): Promise<MeetingActionResult> => {
    const runtime = deps.runtime();
    const row = await runtime.access.receptionist(slug);
    if (row === undefined) throw new MeetingRefusal(`No receptionist ${slug}; see cardea receptionist list.`);
    if (row.state !== 'ready') throw new MeetingRefusal(`${slug} is ${row.state}; run cardea doctor.`);

    const warn = (error: unknown, message: string) => deps.warn(slug, error, message);
    const opened: (() => Promise<void>)[] = [];
    const closeAll = async (): Promise<void> => {
      for (const close of opened.splice(0).reverse()) {
        await close().catch((error: unknown) => warn(error, 'something opened for a meeting failed to close'));
      }
    };
    try {
      const file = await openReceptionistFile(home, slug);
      opened.push(file.close);
      const { store } = file;
      const { document } = await readSettings(store);
      const settings = meetingsOf(document);
      // A join may cost money, so a receptionist that could not say a word in the meeting does not start one.
      if ((await recordingPolicyOf(store)()).audioDefault === null) {
        throw new MeetingRefusal(new RecordingNotChosenError(slug).message);
      }
      if ((await runtime.choose(slug, 'llm')) === null) {
        throw new MeetingRefusal(`${slug} has no model yet; run the setup wizard for it, or cardea doctor.`);
      }
      const { receptionistName } = await settingsConfigSource({
        readSettings: async () => document as unknown as ScreeningSettingsDocument,
      })
        .load()
        .catch(() => {
          throw new MeetingRefusal(`${slug} has no usable screening rules; run the setup wizard for it.`);
        });
      const salt = await ensureContactSalt(store);

      const joiners = await openJoiners(joinerChoices(document, deps.kinds), {
        async create({ id, settings: chosen }) {
          const adapter = registry.get(id);
          if (adapter === undefined) throw new Error(`${id} is not in this build`);
          return adapter.create(await runtime.access.scopeFor(slug, adapter), adapter.settingsSchema.parse(chosen));
        },
        async phone() {
          const phone = await runtime.resolver.get(slug, 'channel');
          if (!phone.ok) throw new Error(phone.reason);
          return phone.instance;
        },
        warn,
      });
      opened.push(joiners.close);

      const meetings = createMeetingStore(store, () => clock.now());
      const startsAt = clock.now();
      const endsAt = startsAt + settings.max_minutes * MINUTE;
      const ways = {
        link: joiners.joiners.some(({ id }) => deps.kinds(id) !== 'dial_in'),
        dialIn: joiners.joiners.some(({ id }) => deps.kinds(id) === 'dial_in'),
      };
      // Only what the number policy allows is stored and handed to a joiner.
      const { platform, link, dialIn } = withinPolicy(given, dialInCountries(document));
      const way: HandWay = {
        platform,
        ...(link === undefined ? {} : { link }),
        ...(dialIn === undefined ? {} : { dialIn }),
      };
      const { id } = await meetings.put(
        {
          origin: 'operator',
          eventUid: `manual:${newOpaqueId()}`,
          originalStart: new Date(startsAt).toISOString(),
          sequence: 0,
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          platform,
          target: way,
        },
        (day) => {
          assertJoinable({ startsAt, endsAt, way: given }, document, ways, day, startsAt);
          return { act: 'join', reason: 'operator' };
        },
        (tx, meetingId) => auditMeeting(tx, store.receptionistId, 'join', meetingId, by),
      );

      // Which joiner the runner is using, and why it leaves: the conversation's record has both.
      let joinerId = joiners.joiners[0]?.id ?? 'channel.meeting';
      let leaveReason: LeaveReason = 'outcome';
      let entered: (state: StoredMeetingRunState) => void = () => {};
      const first = new Promise<StoredMeetingRunState>((resolve) => {
        entered = resolve;
      });
      const port: MeetingStorePort = {
        async record(state) {
          joinerId = state.joinerId ?? joinerId;
          try {
            await meetings.record(state);
          } catch (error) {
            warn(error, 'a state of a meeting could not be stored');
          } finally {
            entered(state.state);
          }
        },
      };
      let conversation: Promise<ReceptionistRuntime> | undefined;
      opened.push(async () => (await conversation)?.close());
      const host: ConversationHost = {
        async begin(init) {
          conversation ??= openReceptionistRuntime({
            home,
            slug,
            runtime,
            registry,
            settings: {
              document: async (own) => (await readSettings(own)).document as unknown as ScreeningSettingsDocument,
            },
            store,
            path: {
              channelId: joinerId,
              runtimeId: 'meeting',
              runtimeAudioRecording: false,
              meeting: () => ({ id, leaveReason }),
            },
            limits: meetingLimits(settings.max_minutes),
            warn,
            live,
          });
          return (await conversation).host.begin(init);
        },
      };
      const run = createMeetingRunner({
        scopeId: slug,
        receptionistName,
        answersFor: row.brand,
        salt,
        joiners: joiners.joiners,
        clock,
        store: port,
        host,
        events: live.bus,
        admitWaitSeconds: settings.admit_wait_seconds,
        onLeaving: (_id, reason) => {
          leaveReason = reason;
        },
      }).start({ meetingId: id, source: sourceOf(way), target: way });

      // A removal of the receptionist waits for the meeting, then ends it, as it does for a call.
      const release = live.hold(slug, {
        // Every join asks the registry first, which says the receptionist is being removed.
        refuse: () => {},
        activeCalls: () => (runs.has(id) ? 1 : 0),
        async stop() {
          void run.leave('drain');
          await finished;
        },
      });
      const finished = run.done
        .catch((error: unknown) => warn(error, 'a meeting ended with a failure'))
        .then(async () => {
          await closeAll();
          runs.delete(id);
          release();
        });
      runs.set(id, { slug, run, store, leaving: false, finished });
      return { ok: true, id, state: await first, changed: true };
    } catch (error) {
      await closeAll();
      throw error;
    }
  };

  return {
    home,

    async start(slugs) {
      for (const slug of slugs) {
        try {
          await withReceptionistFile(home, slug, (store) => createMeetingStore(store).closeAbandoned());
        } catch (error) {
          deps.warn(slug, error, 'the meetings left open by an earlier run could not be closed');
        }
      }
    },

    async join(slug, wanted, by) {
      if (closing !== undefined) return { ok: false, reason: 'The service is stopping; nothing was joined.' };
      const started = begin(slug, wanted, by);
      starting.add(started);
      try {
        return await started;
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      } finally {
        starting.delete(started);
      }
    },

    async leave(slug, { id, handedOver }, by) {
      const held = runs.get(id);
      if (held === undefined || held.slug !== slug) {
        const stored = await withReceptionistFile(home, slug, (store) => createMeetingStore(store).get(id));
        if (stored === undefined) return { ok: false, reason: `There is no such meeting for ${slug}.` };
        return { ok: true, id, state: stored.state, changed: false };
      }
      const changed = !held.leaving;
      held.leaving = true;
      if (changed) await auditMeeting(held.store, held.store.receptionistId, 'leave', id, by);
      const { state } = await held.run.leave(handedOver ? 'handed_over' : 'operator');
      await held.finished;
      return { ok: true, id, state, changed };
    },

    close() {
      closing ??= (async () => {
        await Promise.allSettled(starting);
        await Promise.all(
          [...runs.values()].map(async ({ run, finished }) => {
            void run.leave('drain');
            await finished;
          }),
        );
      })();
      return closing;
    },
  };
}
