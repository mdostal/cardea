// The meeting runner (j3-meeting-join-contract, plan section 4.2): the only code that calls a
// meeting joiner, and the code that calls the conversation host for a meeting (an adapter never does).
// For one meeting it:
// 1. asks each joiner, in order, whether it takes the target (`canJoin`, offline) and uses the first
//    that does; when that one fails with `unreachable` or `provider_error`, it tries the next, once.
//    A refusal, or `bad_target`, is final: a meeting that said no is never retried another way;
// 2. bounds the wait to be let in with `admit_wait_seconds`, then aborts and leaves with `not_admitted`;
// 3. on `joined`, calls `ConversationHost.begin` with the meeting's contact; the opening line is the
//    fixed announcement, spoken by code. When `begin` refuses, the joiner leaves without a word;
// 4. runs the conversation through the shared text session, or hands it once to the joiner's runtime;
//    When the outcome is to put somebody through and the way in can ring them, it asks the operator into
//    the meeting; if nobody takes it, a second conversation takes a message, and both are one record;
// 5. on a leave (operator, drain, the conversation's outcome, or the joiner reporting the end), says
//    one fixed leaving line where it still can, finishes the session and calls `leave`;
// 6. publishes a `meeting.state` and writes the store at each change.
//
// Trust rules: a join result is validated, so platform text never gets in; events, store rows and
// log entries hold ids and enums only, never the link, the dial-in digits or a speaker label. The
// display name is built here, `<receptionist name> (AI assistant)`; a caller cannot pass another.
import type { ConversationHost, EndHow, LiveConversation, MessageAfterForward } from '../contracts/channel.js';
import {
  AI_ASSISTANT_SUFFIX,
  FALLBACK_FAILURES,
  type JoinFailure,
  type JoinRefusal,
  type JoinResult,
  JoinResultSchema,
  type LeaveReason,
  type MeetingEnd,
  MeetingEndSchema,
  type MeetingJoiner,
  type MeetingJoinTarget,
  MeetingJoinTargetSchema,
  type MeetingMedia,
} from '../contracts/meeting.js';
import type { ConversationEventBus } from '../events/bus.js';
import type { MeetingState } from '../events/types.js';
import { type MeetingSource, meetingContact } from './contact.js';
import type { MeetingStorePort, StoredMeetingRunState } from './store-port.js';
import { startTextSession, type TextSession, type TextSessionTimers } from './text-session.js';

/** The default bound on the wait to be let in (`meetings.admit_wait_seconds`). */
export const DEFAULT_ADMIT_WAIT_SECONDS = 300;

/** The runner's clock: the time for store rows, and timers for the admit wait and the silence tick. */
export interface MeetingRunnerClock extends TextSessionTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** One joiner in the configured order, with its channel adapter id. */
export interface OrderedJoiner {
  id: string;
  joiner: MeetingJoiner;
}

/** One log entry: ids and enums only. */
export interface MeetingLogEntry {
  msg: 'meeting.state';
  meetingId: string;
  state: MeetingState;
  joinerId?: string;
  reason?: string;
}

export interface MeetingRunnerDeps {
  /** The receptionist (the bus scope). */
  scopeId: string;
  /** The receptionist's own name, from its configuration. */
  receptionistName: string;
  /** Whom the receptionist answers for, from its configuration. */
  answersFor: string;
  /** The receptionist's contact salt. */
  salt: string;
  joiners: readonly OrderedJoiner[];
  clock: MeetingRunnerClock;
  store: MeetingStorePort;
  host: ConversationHost;
  events: Pick<ConversationEventBus, 'publishMeeting'>;
  admitWaitSeconds?: number;
  log?: (entry: MeetingLogEntry) => void;
  /**
   * Called once, before the conversation is ended, with why the receptionist leaves: the conversation's
   * record is written as it ends. A conversation that ends by itself is recorded before this is called.
   */
  onLeaving?: (meetingId: string, reason: LeaveReason) => void;
}

/** Why the run is stopped from outside: the operator, the operator taking over, or the service draining. */
export type MeetingStop = Extract<LeaveReason, 'operator' | 'handed_over' | 'drain'>;

/** What a run is asked to join. The display name is not the caller's to choose. */
export type MeetingRunTarget = Omit<MeetingJoinTarget, 'displayName'> & { displayName?: string };

export interface MeetingRunRequest {
  meetingId: string;
  source: MeetingSource;
  target: MeetingRunTarget;
}

export type MeetingRunResult =
  | { state: 'ended'; reason: LeaveReason; joinerId: string }
  | { state: 'failed'; reason: JoinRefusal | JoinFailure | 'cancelled'; joinerId?: string };

export interface MeetingRun {
  readonly meetingId: string;
  /**
   * Leaves the meeting. Idempotent; resolves when it is done. An operator's stop of a join still under
   * way ends with the reason `cancelled`.
   */
  leave(reason: MeetingStop): Promise<MeetingRunResult>;
  /** The text session, while one runs: operator takeover speaks through its `output`. */
  textSession(): TextSession | undefined;
  readonly done: Promise<MeetingRunResult>;
}

export interface MeetingRunner {
  start(request: MeetingRunRequest): MeetingRun;
}

/** The display name every link join uses. */
export function meetingDisplayName(receptionistName: string): string {
  const name = receptionistName.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Receptionist';
  return `${name} ${AI_ASSISTANT_SUFFIX}`;
}

/** The fixed announcement, spoken by code before anyone is heard: an AI assistant, and whom it answers for. */
export function meetingAnnouncement(receptionistName: string, answersFor: string): string {
  return `Hello, this is ${receptionistName}, an AI assistant answering for ${answersFor}. I keep notes of this conversation.`;
}

/** The fixed line said when the operator could not be reached: the meeting can still leave a message. */
export function meetingForwardFailedLine(answersFor: string): string {
  return `Sorry, I could not reach ${answersFor} to join this meeting. I can take a message instead. What would you like me to pass on?`;
}

/** The fixed line said before leaving, where the receptionist can still speak. */
export function meetingLeavingLine(receptionistName: string): string {
  return `This is ${receptionistName}, the AI assistant. I am leaving the meeting now. Goodbye.`;
}

const isMeetingEnd = (value: string): value is MeetingEnd => MeetingEndSchema.safeParse(value).success;

/** How a leave reason ends the conversation's record. */
function endHowFor(reason: LeaveReason): EndHow {
  if (reason === 'operator' || reason === 'handed_over') return { by: 'operator_ended' };
  if (reason === 'outcome') return { by: 'engine' };
  return { by: 'caller_hung_up' };
}

const STOPPED = Symbol('stopped');

export function createMeetingRunner(deps: MeetingRunnerDeps): MeetingRunner {
  const admitWaitMs = (deps.admitWaitSeconds ?? DEFAULT_ADMIT_WAIT_SECONDS) * 1000;

  return {
    start(request) {
      const { meetingId } = request;
      const stopper = new AbortController();
      let stopReason: MeetingStop | undefined;
      /** The reason of a run stopped before its conversation began. */
      const stoppedJoin = (): LeaveReason => (stopReason === 'drain' ? 'drain' : 'cancelled');
      let session: TextSession | undefined;
      let leaving: Promise<MeetingRunResult> | undefined;
      let leaveNow: ((reason: LeaveReason) => Promise<MeetingRunResult>) | undefined;

      const publish = (state: MeetingState, extra: { joinerId?: string; reason?: string } = {}) => {
        const data = {
          state,
          ...(extra.joinerId === undefined ? {} : { joinerId: extra.joinerId }),
          ...(extra.reason === undefined ? {} : { reason: extra.reason }),
        };
        try {
          deps.events.publishMeeting({
            scopeId: deps.scopeId,
            meetingId,
            type: 'meeting.state',
            data: data as Parameters<typeof deps.events.publishMeeting>[0]['data'],
          });
        } catch {
          // An invalid event is counted by the bus and dropped; it never fails a meeting.
        }
        deps.log?.({ msg: 'meeting.state', meetingId, ...data });
      };
      const store = async (
        state: StoredMeetingRunState,
        extra: { joinerId?: string; reason?: JoinRefusal | JoinFailure | LeaveReason } = {},
      ) => {
        await deps.store
          .record({ scopeId: deps.scopeId, meetingId, state, ...extra, at: deps.clock.now() })
          .catch(() => {});
      };

      /** Joins with one joiner, bounded by the admit wait and by a leave asked for meanwhile. */
      async function joinOnce(
        entry: OrderedJoiner,
        target: MeetingJoinTarget,
      ): Promise<JoinResult | { state: 'stopped'; reason: LeaveReason }> {
        const abort = new AbortController();
        let timedOut = false;
        let waited = false;
        const timer = deps.clock.setTimeout(() => {
          timedOut = true;
          abort.abort();
        }, admitWaitMs);
        const onStop = () => abort.abort();
        stopper.signal.addEventListener('abort', onStop, { once: true });
        const stopped = new Promise<typeof STOPPED>((resolve) => {
          if (abort.signal.aborted) resolve(STOPPED);
          abort.signal.addEventListener('abort', () => resolve(STOPPED), { once: true });
        });
        const joining = Promise.resolve()
          .then(() =>
            entry.joiner.join({
              meetingId,
              target,
              signal: abort.signal,
              onWaiting: () => {
                if (waited || abort.signal.aborted) return;
                waited = true;
                publish('waiting', { joinerId: entry.id });
              },
            }),
          )
          .then(
            (raw): JoinResult => {
              const parsed = JoinResultSchema.safeParse(raw);
              // A result that is not one of the three, or carries anything else, is the provider's error.
              return parsed.success ? parsed.data : { state: 'failed', reason: 'provider_error' };
            },
            (): JoinResult => ({ state: 'failed', reason: 'provider_error' }),
          );
        try {
          const settled = await Promise.race([joining, stopped]);
          if (settled !== STOPPED && !abort.signal.aborted) return settled;
          // Aborted: whatever the join still brings is let go of, and a media it opened is closed.
          void joining.then((late) => (late.state === 'joined' ? late.media.close() : undefined)).catch(() => {});
          if (settled !== STOPPED && settled.state === 'joined') void settled.media.close().catch(() => {});
          return { state: 'stopped', reason: timedOut ? 'not_admitted' : stoppedJoin() };
        } finally {
          deps.clock.clearTimeout(timer);
          stopper.signal.removeEventListener('abort', onStop);
        }
      }

      async function run(): Promise<MeetingRunResult> {
        const parsedTarget = MeetingJoinTargetSchema.safeParse({
          ...request.target,
          displayName: meetingDisplayName(deps.receptionistName),
        });
        const candidates = parsedTarget.success
          ? deps.joiners.filter((entry) => {
              try {
                return entry.joiner.canJoin(parsedTarget.data);
              } catch {
                return false;
              }
            })
          : [];
        if (!parsedTarget.success || candidates.length === 0) {
          publish('failed', { reason: 'bad_target' });
          await store('failed', { reason: 'bad_target' });
          return { state: 'failed', reason: 'bad_target' };
        }
        const target = parsedTarget.data;

        let chosen: OrderedJoiner | undefined;
        let joined: MeetingMedia | undefined;
        let fellBack = false;
        for (let i = 0; i < candidates.length; i++) {
          const entry = candidates[i] as OrderedJoiner;
          publish('joining', { joinerId: entry.id });
          await store('joining', { joinerId: entry.id });
          const result = await joinOnce(entry, target);
          if (result.state === 'stopped') {
            await entry.joiner.leave(meetingId, result.reason).catch(() => {});
            publish('left', { joinerId: entry.id, reason: result.reason });
            await store('ended', { joinerId: entry.id, reason: result.reason });
            return { state: 'ended', reason: result.reason, joinerId: entry.id };
          }
          if (result.state === 'joined') {
            chosen = entry;
            joined = result.media;
            break;
          }
          const retry =
            result.state === 'failed' &&
            FALLBACK_FAILURES.includes(result.reason) &&
            !fellBack &&
            i + 1 < candidates.length &&
            !stopper.signal.aborted;
          if (!retry) {
            publish('failed', { joinerId: entry.id, reason: result.reason });
            await store('failed', { joinerId: entry.id, reason: result.reason });
            return { state: 'failed', reason: result.reason, joinerId: entry.id };
          }
          fellBack = true;
        }
        if (chosen === undefined || joined === undefined) {
          publish('failed', { reason: 'bad_target' });
          await store('failed', { reason: 'bad_target' });
          return { state: 'failed', reason: 'bad_target' };
        }
        return inMeeting(chosen, joined);
      }

      async function inMeeting(entry: OrderedJoiner, media: MeetingMedia): Promise<MeetingRunResult> {
        let conversation: LiveConversation;
        /** Somebody in the meeting has said something; a joiner never passes on what a bridge says. */
        let heard = false;
        const contact = meetingContact(deps.salt, request.source);
        try {
          if (stopper.signal.aborted) throw new Error('stopped before the conversation began');
          const begun = await deps.host.begin({ channelSessionRef: meetingId, contact, mode: 'screen' });
          conversation = {
            ...begun,
            openingLine: meetingAnnouncement(deps.receptionistName, deps.answersFor),
            handler: (turn, signal) => {
              heard = true;
              return begun.handler(turn, signal);
            },
          };
          if (media.kind === 'text') {
            session = startTextSession({ media, conversation, contact, timers: deps.clock });
          }
        } catch {
          // `begin` refused (or a leave came first): leave without a word.
          const reason = stoppedJoin();
          await media.close().catch(() => {});
          await entry.joiner.leave(meetingId, reason).catch(() => {});
          if (stopReason === undefined) {
            publish('failed', { joinerId: entry.id, reason: 'cancelled' });
            await store('failed', { joinerId: entry.id, reason: 'cancelled' });
            return { state: 'failed', reason: 'cancelled', joinerId: entry.id };
          }
          publish('left', { joinerId: entry.id, reason });
          await store('ended', { joinerId: entry.id, reason });
          return { state: 'ended', reason, joinerId: entry.id };
        }

        const live = conversation;
        publish('in_meeting', { joinerId: entry.id });
        await store('in_meeting', { joinerId: entry.id });

        /** The operator was asked into the meeting: what came of it, for the conversation's record. */
        let asked: { targetId: string; reached: 'yes' | 'no'; messageAfter?: MessageAfterForward } | undefined;
        const endHow = (reason: LeaveReason): EndHow => {
          const how = endHowFor(reason);
          // Nobody spoke: a limit that ended the conversation leaves no message from a machine.
          if (!heard && how.by !== 'operator_ended' && live.outcome() !== undefined) {
            return { by: 'engine', nobodySpoke: true };
          }
          if (asked === undefined || (how.by === 'operator_ended' && asked.reached === 'no')) return how;
          const { targetId, reached, messageAfter } = asked;
          return {
            by: 'forward_result',
            result: { targetId, mode: 'cold', reached },
            ...(messageAfter === undefined ? {} : { messageAfter }),
          };
        };
        /** The conversation that only takes a message, after a forward nobody took. It is never finished itself. */
        let fallback: LiveConversation | undefined;

        let result: Promise<MeetingRunResult> | undefined;
        let settle: (p: Promise<MeetingRunResult>) => void = () => {};
        const left = new Promise<MeetingRunResult>((resolve) => {
          settle = resolve;
        });
        const leave = (reason: LeaveReason): Promise<MeetingRunResult> => {
          if (result !== undefined) return result;
          result = (async () => {
            deps.onLeaving?.(meetingId, reason);
            const canSpeak = !isMeetingEnd(reason);
            if (session !== undefined) {
              const current = session;
              await current.end(endHow(reason), canSpeak ? meetingLeavingLine(deps.receptionistName) : undefined);
            } else {
              if (fallback !== undefined && asked !== undefined) {
                const action = fallback.outcome()?.action;
                if (action?.type === 'take_message') asked.messageAfter = action.message;
                fallback.discard?.(endHowFor(reason));
              }
              await live.finish(endHow(reason)).catch(() => undefined);
            }
            await entry.joiner.leave(meetingId, reason).catch(() => {});
            await media.close().catch(() => {});
            publish('left', { joinerId: entry.id, reason });
            await store('ended', { joinerId: entry.id, reason });
            return { state: 'ended', reason, joinerId: entry.id } as MeetingRunResult;
          })();
          settle(result);
          return result;
        };
        leaveNow = leave;

        media.onState((signal) => {
          if (isMeetingEnd(signal)) void leave(signal);
        });
        if (stopReason !== undefined) return leave(stopReason);

        if (session !== undefined) {
          // The conversation ended by itself (its outcome or a limit): leave with `outcome`.
          void session.done.then(
            () => leave('outcome'),
            () => leave('outcome'),
          );
        } else if (media.kind === 'runtime') {
          const ringOperator = async (targetId: string): Promise<void> => {
            asked = { targetId, reached: 'no' };
            const came = await media.forward?.(targetId);
            if (result !== undefined) return;
            if (came?.reached === 'yes') {
              asked.reached = 'yes';
              // The operator is in the meeting on this way in: it ends when they leave, and not before.
              await came.over;
              void leave('handed_over');
              return;
            }
            const begun = await deps.host.begin({ channelSessionRef: meetingId, contact, mode: 'message_only' });
            fallback = { ...begun, openingLine: meetingForwardFailedLine(deps.answersFor) };
            if (result !== undefined) {
              fallback.discard?.();
              return;
            }
            fallback.signal.addEventListener('abort', () => void leave('outcome'), { once: true });
            await media.attach(fallback, contact);
          };
          live.signal.addEventListener(
            'abort',
            () => {
              const action = live.outcome()?.action;
              if (result === undefined && action?.type === 'forward' && media.forward !== undefined) {
                ringOperator(action.targetId).catch(() => leave('lost'));
              } else void leave('outcome');
            },
            { once: true },
          );
          try {
            await media.attach(live, contact);
          } catch {
            return leave('lost');
          }
        }
        // `leave` is always reached: by the session's end, the runtime's end, the joiner or a stop.
        return left;
      }

      const done = run();
      done.catch(() => {});

      return {
        meetingId,
        textSession: () => session,
        done,
        leave(reason) {
          leaving ??= (async () => {
            stopReason ??= reason;
            stopper.abort();
            if (leaveNow !== undefined) return leaveNow(reason);
            return done;
          })();
          return leaving;
        },
      };
    },
  };
}
