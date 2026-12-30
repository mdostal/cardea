// The takeover service (ui-takeover-ops, D47): one receptionist's live conversations as an operator
// steers them. Each is in mode `model` (the model answers) or `operator` (a person does, and the
// model is not called). `withTakeover` (host-wrapper.ts) registers every conversation the host
// begins; the operations call the five actions.
//
// Rules.
// - An operator's line is speech and history, nothing more. It is spoken word for word and kept as an
//   `assistant` line; it is never a rule, a notice or a context part, and never counts as something
//   the caller said.
// - A forward names a configured target by its id. The service never sees a number.
// - The limits and the monitor are the engine's. While an operator holds a call the engine is told
//   (`hold`), and the limits meant for the model (silence, turns) do not end it; the call length does.
//   An operator who leaves a caller waiting is the idle release below, not the silence limit (PANT-3303).
// - The actions of one call run one at a time, so a line, a take and a release land in the order they
//   were asked for. `end` is the exception: it waits for nothing.
// - A takeover with no operator line for `TAKEOVER_IDLE_MS` goes back to the model by itself.
// - The operator holding a call is warned `HELD_LENGTH_WARNING_MS` before the call-length limit ends it
//   (`takeover.time_left`), once per take; at once when less than that is left at the take (PANT-3304).
import type { Clock } from '@cardea/conversation';
import {
  type ForwardResult,
  type LiveChannelAdapter,
  type MessageKindChannel,
  OPERATOR_ENDED,
  type VoiceRuntimeAdapter,
} from '../contracts/index.js';
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import { forwardReports } from '../events/instrument.js';
import { EVENT_ID_PATTERN, type EventData, type SESSION_CONTROLS, untrustedText } from '../events/types.js';
import { checkOperatorLine, lineRate, OPERATOR_LINE_REFUSALS } from './operator-line.js';
import {
  type ForwardTargetView,
  type TakeoverAccess,
  type TakeoverActor,
  TakeoverError,
  type TakeoverMode,
} from './types.js';

/** How long a takeover may go without an operator line before the model answers again. */
export const TAKEOVER_IDLE_MS = 120_000;

/** How long before the call-length limit the operator holding the call is warned (PANT-3304). */
export const HELD_LENGTH_WARNING_MS = 60_000;

/** How many calls ended by the operator are remembered, so ending one again is not an error. */
const ENDED_KEPT = 200;

/** How a line and an end reach the caller: the call's voice runtime and channel, or a text channel. */
export interface OperatorOutput {
  /** Whether a line can be spoken outside a model turn; without it there is no `say` and no `take`. */
  readonly operatorSpeech: boolean;
  speak(sessionId: string, text: string): Promise<void>;
  terminate(sessionId: string, reasonCode: string, opts?: { speak?: string }): Promise<void>;
  /** Puts the call through. Absent on a channel with no telephony: the forward is then simulated. */
  forwardNow?: NonNullable<LiveChannelAdapter['forwardNow']>;
  /**
   * Set where the conversation is held in a meeting: it is not put through, the people in it are told
   * by these lines when an operator starts and stops speaking through the receptionist, and the last
   * one closes it in place of the operator's own closing line (j3-meeting-screening).
   */
  readonly meeting?: { readonly taken: string; readonly released: string; readonly leaving: string };
  /**
   * Told when an operator takes the call and when it goes back (PANT-2921): a speech-to-speech runtime
   * closes its model's session on `take`, so nothing reaches the model, and opens a new one on `release`.
   */
  take?(sessionId: string): Promise<void>;
  release?(sessionId: string): Promise<void>;
}

/** A runtime whose model must be closed while an operator holds the call. */
interface HeldRuntime {
  take(sessionId: string): Promise<void>;
  release(sessionId: string): Promise<void>;
}

const holdsModel = (runtime: object): runtime is HeldRuntime =>
  typeof (runtime as Partial<HeldRuntime>).take === 'function' &&
  typeof (runtime as Partial<HeldRuntime>).release === 'function';

/** The output of a call on a voice runtime; `channel` is the live channel the call came in on, once it is open. */
export function callOutput(
  runtime: VoiceRuntimeAdapter,
  channel: () => Pick<LiveChannelAdapter, 'forwardNow'> | undefined,
): OperatorOutput {
  return {
    operatorSpeech: runtime.capabilities.operatorSpeech && runtime.speak !== undefined,
    async speak(sessionId, text) {
      await runtime.speak?.(sessionId, text);
    },
    terminate: (sessionId, reasonCode, opts) => runtime.terminate(sessionId, reasonCode, opts),
    async forwardNow(sessionId, targetId, opts) {
      const forwardNow = channel()?.forwardNow;
      if (forwardNow === undefined) throw new Error('the channel of this call cannot put it through');
      await forwardNow(sessionId, targetId, opts);
    },
    ...(holdsModel(runtime)
      ? {
          take: (sessionId: string) => runtime.take(sessionId),
          release: (sessionId: string) => runtime.release(sessionId),
        }
      : {}),
  };
}

/** The output of a text channel: lines are sent, an end is the closing line, and a forward is simulated. */
export function messageOutput(channel: Pick<MessageKindChannel, 'send'>): OperatorOutput {
  return {
    operatorSpeech: channel.send !== undefined,
    async speak(sessionId, text) {
      await channel.send?.(sessionId, text);
    },
    async terminate(sessionId, _reasonCode, opts) {
      if (opts?.speak !== undefined) await channel.send?.(sessionId, opts.speak);
    },
  };
}

/** One live conversation as the wrapper hands it over. */
export interface HeldConversation {
  readonly sessionId: string;
  readonly mode: 'screen' | 'message_only';
  /** Whether the conversation has ended or been decided; nothing can steer it any more. */
  over(): boolean;
  /** The caller's turns so far. */
  turns(): number;
  /** Aborts the model's reply in flight and resolves when its turn is in the history. */
  abortReply(): Promise<void>;
  /** Keeps a spoken line in the engine's history. */
  noteSaid(text: string): void;
  /** Fixes how the conversation ends, whatever the channel then reports. */
  endAs(how: { by: typeof OPERATOR_ENDED } | { by: 'forward_result'; result: ForwardResult }): void;
  /** Ends the conversation for a channel that follows its signal. */
  stop(): void;
  /** Tells the engine whether a person answers in place of the model, for its limits. */
  hold(held: boolean): void;
  /** When the call-length limit ends the conversation, on the service's clock; absent without one. */
  endsAt(): number | undefined;
}

export interface TakeoverAudit {
  sessionId: string;
  action: TakeoverAction;
  /** Absent when the takeover went back to the model by itself. */
  by?: TakeoverActor;
}
export type TakeoverAction = EventData<'takeover.state'>['action'];

export interface TakeoverTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TakeoverServiceDeps {
  output: OperatorOutput;
  clock: Clock;
  timers: TakeoverTimers;
  bus: ConversationEventBus;
  /** The receptionist's targets (ids and labels, first one first) and closing lines, as its settings hold them now. */
  screening(): Promise<{
    forwardTargets: readonly { id: string; label: string }[];
    closingLines: { forwarded: string; limit: string };
  }>;
  /** The protected values the receptionist holds; no line may carry one. */
  secrets?(): readonly string[];
  /** Writes the audit row of an action that took effect: ids and closed words, never a line. */
  audit?(entry: TakeoverAudit): Promise<void>;
  /** Told of every line spoken outside a model turn, for the transcript of the call record. */
  onSpoken?(sessionId: string, text: string, by: 'operator' | 'model'): void;
  /** Receives failures, never anything that was said. */
  warn?(error: unknown, message: string): void;
}

export interface TakeoverService extends TakeoverAccess {
  /** A conversation started; returns the function that says it is over. */
  register(conversation: HeldConversation): () => void;
  /**
   * Speaks a fixed line of the receptionist to the caller, runs `after` and keeps the line in the
   * history, the events and the transcript, in order with the operator's other actions.
   */
  announce<T>(sessionId: string, line: string, after: () => Promise<T>): Promise<T>;
  /**
   * Keeps a fixed line the channel has spoken itself in the history, the events and the transcript.
   * False when the session is not held here any more.
   */
  noted(sessionId: string, line: string): boolean;
  /** Whether a line can be spoken outside a model turn on this path. */
  readonly speaks: boolean;
  /** Whether this path can ring a phone when a caller is put through; a text channel and a meeting cannot. */
  readonly dials: boolean;
  /** True while the model must not answer: an operator holds the conversation, or it is ending. */
  holds(sessionId: string): boolean;
  /** True for a live session, and for one the operator ended. */
  knows(sessionId: string): boolean;
  /** The controls a new session of this mode offers, from what its runtime and channel can do. */
  controls(mode: 'screen' | 'message_only'): (typeof SESSION_CONTROLS)[number][];
}

interface SessionState {
  readonly conversation: HeldConversation;
  mode: TakeoverMode;
  /** The session is ending or leaving for a forward; no further action applies. */
  leaving: boolean;
  queue: Promise<unknown>;
  readonly rate: ReturnType<typeof lineRate>;
  /** Last operator line, or the take. */
  activeAt: number;
  idle?: unknown;
  /** The warning of the call-length limit, armed while an operator holds the call. */
  lengthWarning?: unknown;
}

export function createTakeoverService(deps: TakeoverServiceDeps): TakeoverService {
  const { output, clock, timers, bus } = deps;
  const warn = deps.warn ?? (() => {});
  const forwards = forwardReports(bus);
  const sessions = new Map<string, SessionState>();
  const ended = new Set<string>();

  // --- state -------------------------------------------------------------------

  const targetsOf = async (sessionId: string): Promise<ForwardTargetView[]> => {
    const state = sessions.get(sessionId);
    if (!steerable(state) || state.conversation.mode !== 'screen' || output.meeting !== undefined) return [];
    // Settings that cannot be read now name no target; the live list must still show the call.
    const setup = await deps.screening().catch(() => undefined);
    return (setup?.forwardTargets ?? []).map(({ id, label }) => ({ id, label }));
  };
  const steerable = (state: SessionState | undefined): state is SessionState =>
    state !== undefined && !state.leaving && !state.conversation.over();

  const find = (sessionId: string): SessionState => {
    const state = sessions.get(sessionId);
    if (!steerable(state)) throw new TakeoverError('not_live');
    return state;
  };

  /** Runs an action after the ones already asked for on this session, if the session is still live then. */
  const inOrder = async <T>(sessionId: string, action: (state: SessionState) => Promise<T>): Promise<T> => {
    const state = find(sessionId);
    const run = state.queue.then(() => action(find(sessionId)));
    state.queue = run.catch(() => undefined);
    return run;
  };

  const needsSpeech = (): void => {
    if (!output.operatorSpeech) throw new TakeoverError('unsupported_by_runtime');
  };

  // --- what others are told ------------------------------------------------------

  const publish = (state: SessionState, action: TakeoverAction, by: TakeoverActor | undefined): void => {
    const ref = bus.session(state.conversation.sessionId);
    if (ref === undefined) return;
    const id = by?.tokenId !== undefined && EVENT_ID_PATTERN.test(by.tokenId) ? by.tokenId : (by?.via ?? 'system');
    emitSafely(bus, {
      ...ref,
      type: 'takeover.state',
      data: { mode: state.mode, action, operatorSessionId: id },
    });
  };

  /** A line was spoken outside a model turn: by the operator, or a fixed line of the receptionist. */
  const spoken = (state: SessionState, text: string, by: 'operator' | 'model'): void => {
    const { sessionId } = state.conversation;
    state.conversation.noteSaid(text);
    const ref = bus.session(sessionId);
    if (ref !== undefined) {
      emitSafely(bus, {
        ...ref,
        type: 'reply.spoken',
        data: { turn: state.conversation.turns(), by },
        untrusted: { text: untrustedText(text, by === 'operator' ? 'operator' : 'assistant') },
      });
    }
    deps.onSpoken?.(sessionId, text, by);
  };

  const audited = async (sessionId: string, action: TakeoverAction, by: TakeoverActor | undefined): Promise<void> => {
    await deps.audit?.({ sessionId, action, ...(by === undefined ? {} : { by }) });
  };

  /** Tells the people in a meeting whom they are speaking to now. A line that cannot be said stops nothing. */
  const tell = async (state: SessionState, line: string | undefined): Promise<void> => {
    if (line === undefined) return;
    try {
      await output.speak(state.conversation.sessionId, line);
      spoken(state, line, 'model');
    } catch (error) {
      warn(error, 'a fixed line could not be spoken');
    }
  };

  const setMode = (state: SessionState, mode: TakeoverMode): void => {
    state.mode = mode;
    state.conversation.hold(mode === 'operator');
  };

  // --- going back to the model by itself -------------------------------------------

  const disarm = (state: SessionState): void => {
    if (state.idle !== undefined) timers.clearTimeout(state.idle);
    state.idle = undefined;
  };

  const arm = (state: SessionState): void => {
    disarm(state);
    if (state.leaving) return;
    const wait = Math.max(0, state.activeAt + TAKEOVER_IDLE_MS - clock.now());
    state.idle = timers.setTimeout(() => {
      state.idle = undefined;
      const { sessionId } = state.conversation;
      if (!steerable(state)) return;
      void inOrder(sessionId, async () => {
        if (state.mode !== 'operator') return;
        // A line went out while this waited its turn.
        if (clock.now() - state.activeAt < TAKEOVER_IDLE_MS) return arm(state);
        await tell(state, output.meeting?.released);
        setMode(state, 'model');
        disarmLength(state);
        await output.release?.(sessionId);
        publish(state, 'release', undefined);
        await audited(sessionId, 'release', undefined);
      }).catch((error) => {
        if (!(error instanceof TakeoverError)) warn(error, 'an idle takeover could not be recorded');
      });
    }, wait);
  };

  // --- the call-length limit while an operator holds the call (PANT-3304) ----------

  const disarmLength = (state: SessionState): void => {
    if (state.lengthWarning !== undefined) timers.clearTimeout(state.lengthWarning);
    state.lengthWarning = undefined;
  };

  /** Tells the live view how long the held call has left, if it is still held and not over. */
  const warnLength = (state: SessionState, endsAt: number): void => {
    if (!steerable(state) || state.mode !== 'operator') return;
    const ref = bus.session(state.conversation.sessionId);
    if (ref === undefined) return;
    const msLeft = Math.max(0, Math.round(endsAt - clock.now()));
    emitSafely(bus, { ...ref, type: 'takeover.time_left', data: { msLeft } });
  };

  /** Arms the warning for this take; a call already that close is warned at once. */
  const armLength = (state: SessionState): void => {
    disarmLength(state);
    const endsAt = state.conversation.endsAt();
    if (endsAt === undefined || state.leaving || state.mode !== 'operator') return;
    const wait = endsAt - HELD_LENGTH_WARNING_MS - clock.now();
    if (wait <= 0) {
      warnLength(state, endsAt);
      return;
    }
    state.lengthWarning = timers.setTimeout(() => {
      state.lengthWarning = undefined;
      warnLength(state, endsAt);
    }, wait);
  };

  /** Nothing more can be done to the session. */
  const leave = (state: SessionState): void => {
    state.leaving = true;
    disarm(state);
    disarmLength(state);
  };

  return {
    register(conversation) {
      const state: SessionState = {
        conversation,
        mode: 'model',
        leaving: false,
        queue: Promise.resolve(),
        rate: lineRate(clock),
        activeAt: clock.now(),
      };
      sessions.set(conversation.sessionId, state);
      return () => {
        leave(state);
        if (sessions.get(conversation.sessionId) === state) sessions.delete(conversation.sessionId);
      };
    },

    speaks: output.operatorSpeech,
    dials: output.forwardNow !== undefined && output.meeting === undefined,
    announce: (sessionId, line, after) =>
      inOrder(sessionId, async (state) => {
        needsSpeech();
        try {
          await output.speak(sessionId, line);
        } catch (error) {
          warn(error, 'a fixed line could not be spoken');
          throw new TakeoverError('not_live');
        }
        try {
          return await after();
        } finally {
          spoken(state, line, 'model');
        }
      }),

    noted(sessionId, line) {
      const state = sessions.get(sessionId);
      if (state !== undefined) spoken(state, line, 'model');
      return state !== undefined;
    },

    holds(sessionId) {
      const state = sessions.get(sessionId);
      return state !== undefined && (state.mode === 'operator' || state.leaving);
    },
    knows: (sessionId) => ended.has(sessionId) || steerable(sessions.get(sessionId)),

    controls: (mode) => [
      ...(output.operatorSpeech ? (['say', 'take', 'release'] as const) : []),
      ...(mode === 'screen' && output.meeting === undefined ? (['forward_now'] as const) : []),
      'end',
    ],

    async forwardTarget(sessionId) {
      return (await targetsOf(sessionId))[0] ?? null;
    },
    forwardTargets: targetsOf,

    say: (sessionId, line, by) =>
      inOrder(sessionId, async (state) => {
        needsSpeech();
        const checked = checkOperatorLine(line, deps.secrets?.());
        if (!checked.ok) throw new TakeoverError('line_refused', OPERATOR_LINE_REFUSALS[checked.refusal]);
        if (!state.rate.take()) throw new TakeoverError('line_refused', OPERATOR_LINE_REFUSALS.too_fast);
        try {
          await output.speak(sessionId, checked.text);
        } catch (error) {
          warn(error, 'an operator line could not be spoken');
          throw new TakeoverError('not_live');
        }
        spoken(state, checked.text, 'operator');
        if (state.mode === 'operator') {
          state.activeAt = clock.now();
          arm(state);
        }
        publish(state, 'say', by);
        await audited(sessionId, 'say', by);
        return { mode: state.mode };
      }),

    take: (sessionId, by) =>
      inOrder(sessionId, async (state) => {
        needsSpeech();
        if (state.mode === 'operator') throw new TakeoverError('already_taken');
        // From here on a new turn is held; then the one being answered, if any, is cut off.
        setMode(state, 'operator');
        state.activeAt = clock.now();
        await state.conversation.abortReply();
        if (!steerable(state)) throw new TakeoverError('not_live');
        await output.take?.(sessionId);
        await tell(state, output.meeting?.taken);
        state.activeAt = clock.now();
        arm(state);
        publish(state, 'take', by);
        armLength(state);
        await audited(sessionId, 'take', by);
      }),

    release: (sessionId, by) =>
      inOrder(sessionId, async (state) => {
        if (state.mode !== 'operator') throw new TakeoverError('not_taken');
        await tell(state, output.meeting?.released);
        setMode(state, 'model');
        await output.release?.(sessionId);
        disarm(state);
        disarmLength(state);
        publish(state, 'release', by);
        await audited(sessionId, 'release', by);
      }),

    forward: (sessionId, targetId, by) =>
      inOrder(sessionId, async (state) => {
        if (output.meeting !== undefined) throw new TakeoverError('forward_in_meeting');
        if (state.conversation.mode === 'message_only') throw new TakeoverError('message_only');
        const { forwardTargets, closingLines } = await deps.screening();
        const target = targetId === undefined ? forwardTargets[0] : forwardTargets.find((t) => t.id === targetId);
        if (target === undefined) throw new TakeoverError(targetId === undefined ? 'no_target' : 'unknown_target');
        // It may have ended while the targets were read.
        find(sessionId);
        leave(state);
        const simulated = output.forwardNow === undefined;
        try {
          if (output.forwardNow === undefined) await output.speak(sessionId, closingLines.forwarded);
          else await output.forwardNow(sessionId, target.id, { speak: closingLines.forwarded });
        } catch (error) {
          warn(error, 'a call could not be put through for the operator');
          // The call goes on as it was, unless it was over already.
          state.leaving = false;
          if (state.mode === 'operator') {
            arm(state);
            armLength(state);
          }
          throw new TakeoverError('not_live');
        }
        publish(state, 'forward_now', by);
        spoken(state, closingLines.forwarded, 'model');
        if (simulated) {
          forwards.attempted(sessionId, target.id, 'operator', 'simulated');
          forwards.result(sessionId, target.id, 'unknown', 'simulated');
          const result = { targetId: target.id, mode: 'simulated', reached: 'unknown', by: 'operator' } as const;
          state.conversation.endAs({ by: 'forward_result', result });
          state.conversation.stop();
        }
        await audited(sessionId, 'forward_now', by);
        return { targetId: target.id, simulated };
      }),

    async end(sessionId, by) {
      if (ended.has(sessionId)) return { changed: false };
      const state = find(sessionId);
      // Nothing is waited for before the call is marked as ending, so a second `end` finds it ended.
      leave(state);
      ended.add(sessionId);
      if (ended.size > ENDED_KEPT) ended.delete(ended.values().next().value as string);
      state.conversation.endAs({ by: OPERATOR_ENDED });
      void state.conversation.abortReply();
      publish(state, 'end', by);
      const row = audited(sessionId, 'end', by);
      row.catch(() => undefined);
      let closingLine = output.meeting?.leaving;
      try {
        closingLine ??= (await deps.screening()).closingLines.limit;
      } catch (error) {
        // Settings that cannot be read never keep a call up.
        warn(error, 'the closing line could not be read');
      }
      // A meeting keeps it itself, once it was said (`noted`).
      if (closingLine !== undefined && output.meeting === undefined) spoken(state, closingLine, 'model');
      try {
        await output.terminate(
          sessionId,
          OPERATOR_ENDED,
          closingLine === undefined ? undefined : { speak: closingLine },
        );
      } finally {
        state.conversation.stop();
      }
      await row;
      return { changed: true };
    },
  };
}
