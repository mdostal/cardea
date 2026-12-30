// The live side of one running service (PANT-2311): the event bus and the journal every conversation
// publishes to, and the receptionists that hold live calls in this process. `startService` builds one
// and hands it to the adapter mechanism, so the host a phone call runs on is the one the operator's
// live list, event stream and recording stop follow. A process that runs no calls (the CLI) builds
// none, and those operations say so.
//
// One receptionist never reaches another's calls (D10): events carry the receptionist's slug as their
// scope, and an action is only ever tried on the runtimes that joined under the slug it names.
import type { StoredBooking } from '../booking/store.js';
import type { Pairing } from '../channels/pairing.js';
import type { ConversationEventBus } from '../events/bus.js';
import type { LiveJournal } from '../events/journal.js';
import { createLiveCalls } from '../events/live-calls.js';
import type { LiveMedia } from '../live-media/index.js';
import type { OperationServices, RecordingAccess } from '../operations/types.js';
import type { OperatorCallPort } from '../operator-call/leg.js';
import type { HandoverPush } from '../push/service.js';
import { RecordingStartError } from '../recording/index.js';
import type { ScreenGate } from '../screen/gate.js';
import { createScreenRoom, type ScreenRoom } from '../screen/room.js';
import type { Slug } from '../store/slug.js';
import type { TakeoverService } from '../takeover/service.js';
import { TakeoverError } from '../takeover/types.js';

/** What a receptionist's running host offers an operator. */
export interface LiveReceptionist {
  readonly recording: RecordingAccess;
  /** Absent on a path an operator cannot act on. */
  readonly takeover?: TakeoverService;
}

/** A channel that holds a receptionist's calls in this process, as a removal needs it. */
export interface LiveChannel {
  /** Refuses new calls from now on and returns at once; the calls in progress go on. */
  refuse(): void;
  /** Calls in progress on this channel. */
  activeCalls(): number;
  /** Ends every call now and resolves when each has ended and its record is written. */
  stop(): Promise<void>;
}

/** What the composition root gives each receptionist's host. */
export interface LiveSide {
  readonly bus: ConversationEventBus;
  readonly journal: LiveJournal;
  /** The receptionist takes calls in this process from now on; returns the function that says it no longer does. */
  join(slug: Slug, receptionist: LiveReceptionist): () => void;
  /** The channel takes this receptionist's calls from now on; returns the function that says it no longer does. */
  hold(slug: Slug, channel: LiveChannel): () => void;
  /** Linking chat accounts to phones: shared by a receptionist's text channels and its phone channel. */
  bookingRequested?(slug: Slug, request: StoredBooking): void;
  pairing?(slug: Slug): Pairing;
  /** The handover push of a receptionist (s12-push); absent, a decided forward goes ahead as before. */
  handover?(slug: Slug): HandoverPush | undefined;
  /** A phone call stored as missed outside a conversation (PANT-3654): sends its `missed` push, `{kind, id}`. */
  missed?(slug: Slug, callId: string): void;
  /** A caller could not be put through: the phone account had no call left. */
  noLine?(slug: Slug): void;
  /** The calls Cardea places to the operator (PANT-3665); their answers arrive on the phone channel's routes. */
  operatorCall?(): OperatorCallPort;
  /** The live pictures of this process's conversations, in memory (s20-camera-mirror). */
  readonly media?: LiveMedia;
}

export type LiveServices = Required<Pick<OperationServices, 'liveCalls' | 'recording' | 'takeover' | 'screen'>>;

export function createLiveSide(
  deps: Pick<
    LiveSide,
    'bus' | 'journal' | 'pairing' | 'bookingRequested' | 'handover' | 'missed' | 'noLine' | 'media' | 'operatorCall'
  >,
): LiveSide & {
  readonly services: LiveServices;
  /** The gate every step of the call screen asks before it runs (s24-listening-gate). */
  readonly screenGate: ScreenGate;
  /** The call screen's room: its gate, each meeting's wall, its one spend per call (s24-points) and ask steps. */
  readonly screenRoom: Pick<ScreenRoom, 'gate' | 'wall' | 'spend' | 'access' | 'attachAsk'>;
  /** The channels that hold calls of this receptionist, and of no other (D10). */
  channels(slug: Slug): readonly LiveChannel[];
  /** Pending waits resolve and the live list stops following the bus. */
  close(): void;
} {
  const calls = createLiveCalls(deps);
  const screen = createScreenRoom(deps.bus);
  // A settings change replaces a receptionist's host while the old one lets its calls end, so one slug
  // can have several.
  const joined = new Map<string, Set<LiveReceptionist>>();
  const of = (slug: Slug): readonly LiveReceptionist[] => [...(joined.get(slug) ?? [])];
  const held = new Map<string, Set<LiveChannel>>();

  return {
    ...deps,
    screenGate: screen.gate,
    screenRoom: screen,
    join(slug, receptionist) {
      screen.watch(slug);
      const held = joined.get(slug) ?? new Set();
      held.add(receptionist);
      joined.set(slug, held);
      return () => {
        held.delete(receptionist);
        if (held.size === 0 && joined.get(slug) === held) joined.delete(slug);
      };
    },
    hold(slug, channel) {
      const channels = held.get(slug) ?? new Set();
      channels.add(channel);
      held.set(slug, channels);
      return () => {
        channels.delete(channel);
        if (channels.size === 0 && held.get(slug) === channels) held.delete(slug);
      };
    },
    channels: (slug) => [...(held.get(slug) ?? [])],
    services: {
      liveCalls: async (_home, slug) => calls.access(slug),
      screen: async (_home, slug) => screen.access(slug),
      recording: async (_home, slug) => ({
        async stop(sessionId, by) {
          for (const receptionist of of(slug)) {
            const result = await receptionist.recording.stop(sessionId, by);
            if (result !== 'not_live') return result;
          }
          return 'not_live';
        },
        async start(sessionId, by) {
          for (const receptionist of of(slug)) {
            try {
              return await receptionist.recording.start(sessionId, by);
            } catch (error) {
              if (!(error instanceof RecordingStartError && error.code === 'not_live')) throw error;
            }
          }
          throw new RecordingStartError('not_live');
        },
      }),
      takeover: async (_home, slug) => {
        const holding = async (sessionId: string): Promise<TakeoverService> => {
          const found = of(slug).find((receptionist) => receptionist.takeover?.knows(sessionId));
          if (found?.takeover === undefined) throw new TakeoverError('not_live');
          return found.takeover;
        };
        return {
          say: async (sessionId, line, by) => (await holding(sessionId)).say(sessionId, line, by),
          take: async (sessionId, by) => (await holding(sessionId)).take(sessionId, by),
          release: async (sessionId, by) => (await holding(sessionId)).release(sessionId, by),
          forwardTarget: async (sessionId) =>
            of(slug)
              .find((receptionist) => receptionist.takeover?.knows(sessionId))
              ?.takeover?.forwardTarget(sessionId) ?? null,
          forwardTargets: async (sessionId) =>
            of(slug)
              .find((receptionist) => receptionist.takeover?.knows(sessionId))
              ?.takeover?.forwardTargets(sessionId) ?? [],
          forward: async (sessionId, targetId, by) => (await holding(sessionId)).forward(sessionId, targetId, by),
          end: async (sessionId, by) => (await holding(sessionId)).end(sessionId, by),
        };
      },
    },
    close: () => {
      calls.close();
      screen.close();
      deps.media?.dispose();
    },
  };
}
