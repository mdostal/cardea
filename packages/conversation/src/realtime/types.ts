// The realtime governor's contract (PANT-2920, D38, proposed D82): what a speech-to-speech runtime
// tells the engine and what it gets back. The runtime moves audio and the model speaks; the
// governor calls no model and decides, in code, what may be heard and what may be done.

import type { ConversationConfig } from '../loop/conversation.js';
import type { ConversationOutcome, ConversationState } from '../loop/types.js';
import type { OutputGuardOptions } from '../safety/guard.js';
import type { ConversationMonitor, GuardReasonCode } from '../safety-types.js';
import type { ContentPart, Turn } from '../turn.js';
import type { RealtimeFunctionDeclaration, RealtimeFunctionName } from './functions.js';

/**
 * Cost units per token, by kind, for one runtime (L11). Audio tokens are priced differently from
 * text, so each runtime states its own weights against the text model's (input 1, output 4).
 */
export interface RealtimeCostMapping {
  inputText: number;
  inputAudio: number;
  outputText: number;
  outputAudio: number;
}

/** What one usage report counts. A missing kind is zero. Reports add up. */
export interface RealtimeUsage {
  inputTextTokens?: number;
  inputAudioTokens?: number;
  outputTextTokens?: number;
  outputAudioTokens?: number;
}

/** What a speech-to-speech runtime reports, apart from function calls. */
export type RealtimeInput =
  /** The caller's turn as the model's input transcript heard it: party parts only, text or DTMF. */
  | { type: 'heard'; turn: Turn }
  /** The next piece of the model's output transcript for one response. */
  | { type: 'reply_delta'; responseId: string; text: string }
  /** The model finished one response. */
  | { type: 'reply_done'; responseId: string }
  /** The caller spoke over a response and heard only `heardText` of it. */
  | { type: 'interrupted'; responseId: string; heardText: string }
  /** A line spoken outside the model, word for word (the opening line, an operator's line). */
  | { type: 'said'; line: string }
  | { type: 'usage'; usage: RealtimeUsage }
  /** Somebody is speaking right now: the silence limit counts from here. */
  | { type: 'activity' };

/**
 * The governor's answer to an input.
 * - `allow`: nothing to do. On a reply piece, `guardedChars` says how much of that response's text
 *   has passed the guard; a speech gate releases audio no further than that.
 * - `refuse`: this response is not to be heard any more. Cut it, and speak `line` word for word.
 * - `end` / `handoff`: the conversation is over. Cut, speak `line`, and close the session.
 * - `drop`: release nothing more of this response and say nothing; it was already cut, interrupted,
 *   or the conversation is over.
 * - `cut`: the application holds back what the response goes on to say (`checkReply`, PANT-3009).
 *   Release nothing more of it and say nothing instead: the turn ends there. The runtime then reports
 *   what the caller heard of it with `interrupted`, as for a barge-in. With `instead`, and only when the
 *   caller heard next to nothing, it speaks that line word for word and reports it with `said` (PANT-4274).
 */
export type RealtimeVerdict =
  | { readonly verdict: 'allow'; readonly guardedChars?: number }
  | { readonly verdict: 'refuse' | 'end' | 'handoff'; readonly reason: GuardReasonCode; readonly line: string }
  | { readonly verdict: 'drop' }
  | { readonly verdict: 'cut'; readonly instead?: string };

/** A function call as the model made it. `arguments` is an object, or the JSON text of one. */
export interface RealtimeFunctionCall {
  name: string;
  arguments?: unknown;
}

/**
 * The fixed result codes. A result never repeats what the call carried, so nothing the caller
 * said comes back through it.
 */
export type RealtimeResultCode =
  | 'ok'
  /** A forward to a target that is not configured, or a decision the gate turned down. */
  | 'not_allowed'
  /** Something the application does not offer now: an option id not offered, a link it cannot send. */
  | 'not_offered'
  /** The gate needs an answer first; `line` asks for it, or `note` tells the model what to ask about. */
  | 'ask_first'
  | 'invalid_arguments'
  /** More function calls in one caller turn than the governor allows, or the same call again. */
  | 'over_budget'
  /** A name outside the closed set: reported to the monitor as a tool call. */
  | 'unknown_function'
  /** The conversation is over. */
  | 'closed';

/** What the runtime hands back to the model, and what it must do itself. */
export interface RealtimeFunctionResult {
  readonly code: RealtimeResultCode;
  /** `look_up` only: entries as `origin: "memory"` parts, data and never instructions. */
  readonly data?: readonly ContentPart[];
  /** A fixed line the runtime speaks word for word, through its TTS voice. */
  readonly line?: string;
  /** What the model is told instead of a fixed line: the application's own words, nothing the caller said (PANT-4292). */
  readonly note?: string;
  /** Set when the call closed the conversation: the runtime ends the session after `line`. */
  readonly ended?: true;
  /** The verdict that closed the conversation, when a guard, monitor or limit did. */
  readonly verdict?: RealtimeVerdict;
}

/** One function call as the governor logs it: names and codes only. */
export interface RealtimeLogEntry {
  readonly sessionId: string;
  readonly name: RealtimeFunctionName | 'undeclared';
  readonly code: RealtimeResultCode;
  readonly atMs: number;
}

/**
 * Everything a governor needs. The decision hooks are the turn loop's own (`ConversationConfig`), so
 * one host builds both; the governor adds the guard's options for the streamed transcript, a
 * required monitor and the runtime's cost mapping. `context` is the search `look_up` runs.
 */
export interface RealtimeGovernorConfig
  extends Pick<
    ConversationConfig,
    | 'limits'
    | 'clock'
    | 'allowedTargets'
    | 'allowedOptions'
    | 'onSelect'
    | 'onInvalidSelect'
    | 'resolveOption'
    | 'onBookingReschedule'
    | 'onSendLink'
    | 'gate'
    | 'factKeys'
    | 'acceptFact'
    | 'heardFacts'
    | 'askBeforeForward'
    | 'askBeforeMessage'
    | 'onLeaving'
    | 'progressNotice'
    | 'context'
    | 'scriptedLines'
    | 'quiet'
    | 'onSignal'
  > {
  /** The output guard's options; its refusal line is `scriptedLines.refusal`. */
  guard: Omit<OutputGuardOptions, 'lines'>;
  /** Required: no realtime conversation runs unwatched. */
  monitor: ConversationMonitor;
  costMapping: RealtimeCostMapping;
  /** Receives every function call's name and result code. */
  log?: (entry: RealtimeLogEntry) => void;
  /**
   * The application's check of a reply as it streams, after the guard passed it (PANT-3009): the
   * speech-to-speech counterpart of `shapeReply`, which cannot take words out of audio already made.
   * It gets the reply's text so far and returns how many of its characters may be released now, or
   * `cut` when the reply goes on to say something the application holds back (a question it may not
   * ask again). With `instead` it names the fixed line for a caller who would otherwise hear nothing. A hook that
   * throws holds nothing back. `done`: the reply ends here, so its last sentence is whole without a full stop.
   */
  checkReply?: (
    text: string,
    state: Readonly<ConversationState>,
    done?: boolean,
  ) => number | 'cut' | { instead: string };
  /**
   * Told each line the other party heard from the model, or from the governor on the application's
   * behalf: a reply that passed, the part of one heard before a cut or an interruption, and an
   * `ask_first` line. For the application's own counts; a hook that throws changes nothing.
   */
  noteSaid?: (text: string) => void;
}

/**
 * The engine's second entry point (L4), beside the turn handler, for a runtime whose model hears and
 * speaks itself. It calls no model. The runtime reports what it hears, what the model says and
 * what it calls; the governor answers each with a verdict or a function result.
 */
export interface RealtimeGovernor {
  readonly sessionId: string;
  /** Aborts when the conversation ends. */
  readonly signal: AbortSignal;
  /** The closed function set to declare to the model. */
  readonly functions: readonly RealtimeFunctionDeclaration[];
  observe(input: RealtimeInput): RealtimeVerdict;
  call(call: RealtimeFunctionCall): Promise<RealtimeFunctionResult>;
  /** Checks silence and duration; the runtime polls it. Returns the closing verdict, once. */
  tick(): RealtimeVerdict | undefined;
  /** As `Conversation.quietLine`: the line the runtime says now, in its own voice, to a caller who went quiet. */
  quietLine(): string | undefined;
  /**
   * A person answers in place of the model (`true`), or the model again (`false`). While a person
   * holds the conversation, silence is not counted and a heard turn counts toward neither the turn
   * limit nor the monitor's turn checks; the duration and DTMF limits still apply. Back with the
   * model, silence counts from then.
   */
  hold(held: boolean): void;
  outcome(): ConversationOutcome | undefined;
  state(): Readonly<ConversationState>;
  /** Ends the conversation from outside; returns the outcome, or the existing one. */
  end(cause: ConversationOutcome['cause']): ConversationOutcome;
  /**
   * The application's progress notice for the model now (`progressNotice`, with the caller's latest
   * words for the application to read), for the runtime to put in the model's context at a turn
   * boundary (PANT-3009). It holds no text the caller stated. `undefined` without the hook, when the
   * hook fails, or when it has nothing to say.
   */
  notice(): string | undefined;
}
