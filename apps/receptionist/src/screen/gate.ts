// The one gate every step of the call screen asks before it runs (s24-listening-gate, proposed D125 (1)). The
// screen adds no listener: its steps are fed only where Cardea is already announced and listening, which is
//
// - the meeting's assistant sitting in (`sitting_in`, announced once, s18-sit-in, proposed D118),
// - Cardea hosting the meeting's conversation itself (`in_meeting`, `in_room`, `operator_asked`; announced by
//   `docs/recording.md`), or
// - local capture running with its notice (D97), told here by the capture service.
//
// Anywhere else every step is `stopped` with `not_in_call`. "Stop recording" or "leave" from anybody, and a capture
// stopped for an objection or a removal, close the gate for the rest of the meeting at once (`listening_stopped`,
// with who stopped it); nothing reopens it. The seat leaving or failing closes it with `ended`; only a local
// capture started afterwards, under its own confirmation and notice, opens it again.
//
// After a stop the ask step may still answer from the lines numbered before it (decision 1 default), and hears
// nothing new. A phone call never has a meeting state, so it is never open: no screen is offered for it.
//
// Every change is published as `screen.state`, one per step, to the operator's stream only. Nothing here reads
// call text, writes text, or turns on `meetings.record_audio`. State lives in memory, like the screen room.
import type { ConversationEventBus } from '../events/bus.js';
import {
  type MeetingStateEvent,
  SCREEN_STEPS,
  type ScreenHearing,
  type ScreenStep,
  type ScreenStepStop,
  type ScreenStopCause,
} from '../events/types.js';

/** The meetings remembered per receptionist; a stopped one is forgotten last. */
export const SCREEN_GATE_MEETINGS_KEPT = 64;

/** What the screen says of one meeting's listening. */
export type ScreenListening =
  | { state: 'listening'; via: ScreenHearing }
  | { state: 'stopped'; reason: Extract<ScreenStepStop, 'not_in_call' | 'ended'> }
  | { state: 'stopped'; reason: 'listening_stopped'; cause: ScreenStopCause; beforeSeq: number };

/** Meeting states in which Cardea is in the call and announced. */
const SEAT_OPEN: Partial<Record<MeetingStateEvent['data']['state'], ScreenHearing>> = {
  sitting_in: 'sitting_in',
  in_meeting: 'hosting',
  in_room: 'hosting',
  operator_asked: 'hosting',
};
/** Meeting states after which the seat is out of the meeting for good. */
export const SEAT_GONE: ReadonlySet<MeetingStateEvent['data']['state']> = new Set<MeetingStateEvent['data']['state']>([
  'left',
  'failed',
  'cancelled',
  'missed',
]);

interface Kept {
  seat?: ScreenHearing;
  seatGone: boolean;
  capture: boolean;
  stop?: { cause: ScreenStopCause; beforeSeq?: number };
  /** What was last published, so a repeated state publishes nothing. */
  told?: string;
}

export interface ScreenGateOptions {
  /** Whether the ask step may answer from lines heard before a stop (decision 1 default: yes). */
  askAfterStop?: boolean;
}

export interface ScreenGate {
  /** Follows `slug`'s meeting states from now on. */
  watch(slug: string): void;
  /** The check every screen step makes before it hears or writes anything new. */
  may(slug: string, meetingId: string, step: ScreenStep): boolean;
  /** Whether the ask step may answer now: while listening, or from what was heard before a stop or the end. */
  mayAnswer(slug: string, meetingId: string): boolean;
  /** The lines the ask step may read: every line while listening, and only those numbered before a stop. */
  heard<T extends { seq: number }>(slug: string, meetingId: string, lines: readonly T[]): T[];
  /** Local capture with its notice started (`true`) or ended, and why (s18-notice, D97). */
  capture(slug: string, meetingId: string, running: boolean, reason?: string): void;
  listening(slug: string, meetingId: string): ScreenListening;
  close(): void;
}

const CAUSES: Record<string, ScreenStopCause | undefined> = {
  stop_recording: 'stop_recording',
  asked_to_leave: 'asked_to_leave',
  objection: 'objection',
  removed: 'removed',
};

function listeningOf(kept: Kept | undefined): ScreenListening {
  if (kept?.stop !== undefined)
    return {
      state: 'stopped',
      reason: 'listening_stopped',
      cause: kept.stop.cause,
      beforeSeq: kept.stop.beforeSeq ?? 0,
    };
  if (kept?.seat !== undefined) return { state: 'listening', via: kept.seat };
  if (kept?.capture) return { state: 'listening', via: 'capture' };
  return { state: 'stopped', reason: kept?.seatGone ? 'ended' : 'not_in_call' };
}

export function createScreenGate(
  bus: Pick<ConversationEventBus, 'subscribeMeetings' | 'publishScreen'>,
  options: ScreenGateOptions = {},
): ScreenGate {
  const askAfterStop = options.askAfterStop ?? true;
  const kept = new Map<string, Map<string, Kept>>();
  const stops = new Map<string, () => void>();

  const keptOf = (slug: string, meetingId: string): Kept => {
    const meetings = kept.get(slug) ?? new Map<string, Kept>();
    kept.set(slug, meetings);
    const found = meetings.get(meetingId) ?? { seatGone: false, capture: false };
    meetings.delete(meetingId);
    meetings.set(meetingId, found);
    while (meetings.size > SCREEN_GATE_MEETINGS_KEPT) {
      const oldest =
        [...meetings].find(([id, entry]) => entry.stop === undefined && id !== meetingId) ?? [...meetings][0];
      if (oldest === undefined) break;
      meetings.delete(oldest[0]);
    }
    return found;
  };

  /**
   * Publishes the meeting's state to every step when it changed; the bus fans out at once. Returns the `seq` of the
   * first event published.
   */
  const tell = (slug: string, meetingId: string, entry: Kept): number | undefined => {
    const now = listeningOf(entry);
    const key = JSON.stringify(now);
    if (entry.told === key) return undefined;
    entry.told = key;
    let first: number | undefined;
    for (const step of SCREEN_STEPS) {
      const data =
        now.state === 'listening'
          ? { step, state: 'running' as const, via: now.via }
          : now.reason === 'listening_stopped'
            ? {
                step,
                state: 'stopped' as const,
                reason: now.reason,
                cause: now.cause,
                ...(entry.stop?.beforeSeq === undefined ? {} : { beforeSeq: entry.stop.beforeSeq }),
              }
            : { step, state: 'stopped' as const, reason: now.reason };
      try {
        const event = bus.publishScreen({
          scopeId: slug,
          meetingId,
          type: 'screen.state',
          audience: 'operator_only',
          data,
        });
        first ??= event.seq;
      } catch {
        // An invalid event is counted by the bus and dropped; the gate itself has already closed.
      }
    }
    return first;
  };

  const onMeeting = (slug: string, event: MeetingStateEvent): void => {
    const { state, reason } = event.data;
    const entry = keptOf(slug, event.meetingId);
    if (entry.stop !== undefined) return;
    if (state === 'listening_stopped') {
      const cause = reason === undefined ? undefined : CAUSES[reason];
      // Somebody stopped it: closed for the rest of the meeting. Else it never sat in (`no_inside_role`, …).
      if (cause !== undefined) entry.stop = { cause, beforeSeq: event.seq };
      else if (entry.seat === 'sitting_in') delete entry.seat;
    } else if (SEAT_OPEN[state] !== undefined) {
      entry.seat = SEAT_OPEN[state];
      entry.seatGone = false;
    } else if (
      state === 'hearing_lost' ||
      state === 'hearing_restored' ||
      state === 'camera_lost' ||
      state === 'camera_restored' ||
      state === 'waiting_for_guest' ||
      state === 'guest_arrived'
    ) {
      return;
    } else {
      delete entry.seat;
      if (SEAT_GONE.has(state)) entry.seatGone = true;
    }
    tell(slug, event.meetingId, entry);
  };

  return {
    watch(slug) {
      if (stops.has(slug)) return;
      stops.set(
        slug,
        bus.subscribeMeetings({ scopeId: slug }, (event) => onMeeting(slug, event)),
      );
    },
    may(slug, meetingId, _step) {
      return listeningOf(kept.get(slug)?.get(meetingId)).state === 'listening';
    },
    mayAnswer(slug, meetingId) {
      const now = listeningOf(kept.get(slug)?.get(meetingId));
      if (now.state === 'listening') return true;
      return askAfterStop && now.reason !== 'not_in_call';
    },
    heard(slug, meetingId, lines) {
      const now = listeningOf(kept.get(slug)?.get(meetingId));
      if (now.state === 'stopped' && now.reason === 'listening_stopped') {
        if (!askAfterStop) return [];
        return lines.filter((line) => line.seq < now.beforeSeq);
      }
      return [...lines];
    },
    capture(slug, meetingId, running, reason) {
      const entry = keptOf(slug, meetingId);
      if (entry.stop !== undefined) return;
      entry.capture = running;
      const cause = reason === undefined ? undefined : CAUSES[reason];
      if (!running && cause !== undefined) {
        // A capture has no meeting state of its own: the stop is numbered by the first screen.state it publishes,
        // and a stop that could not be numbered keeps no line at all.
        const stop: { cause: ScreenStopCause; beforeSeq?: number } = { cause };
        entry.stop = stop;
        stop.beforeSeq = tell(slug, meetingId, entry) ?? 0;
        entry.told = JSON.stringify(listeningOf(entry));
        return;
      }
      tell(slug, meetingId, entry);
    },
    listening(slug, meetingId) {
      return listeningOf(kept.get(slug)?.get(meetingId));
    },
    close() {
      for (const stop of stops.values()) stop();
      stops.clear();
      kept.clear();
    },
  };
}
