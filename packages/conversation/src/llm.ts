// The model port (s1-contracts). An adapter wraps a provider (through the
// Vercel AI SDK in the application) and returns a value parsed against the
// caller's schema. Types and one error class only; an implementation needs
// only web globals (`AbortSignal`, promises).
import type { ZodType } from 'zod';
import type { ModelInput } from './safety-types.js';
import type { NoToolsMarker } from './trust/no-tools.js';

/**
 * One earlier message of this conversation, sent beside `ModelInput`.
 * `assistant` is the engine's own earlier reply; `party` is what the other
 * party said, which is untrusted data like any `origin: "party"` part.
 * History is not a rules channel: nothing in it is ever a rule.
 */
export interface HistoryMessage {
  role: 'party' | 'assistant';
  text: string;
}

/**
 * One model call. Untrusted text reaches the model only inside
 * `input.context` or `history`; the rules come only from `input.rules`.
 * `noTools` is required: the model is offered no tools.
 */
export interface LlmRequest<T> {
  input: ModelInput;
  history: readonly HistoryMessage[];
  schema: ZodType<T>;
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
  noTools: NoToolsMarker;
  /**
   * How much the model may think before it answers, for work nobody waits for (PANT-3537). Absent: as
   * little as the model can, because a caller is waiting. Thinking counts against `maxOutputTokens`.
   */
  thinking?: 'low' | 'medium' | 'high';
  /**
   * Told of the answer while it is being written (PANT-4120), by an adapter that `streams`; others ignore it. The value
   * has not passed `schema`, and its last field may be half written: a field is whole once another follows it. What
   * `generate` returns stays the answer, and a wrapper may still change it: nothing told here may be said.
   */
  onPartial?: (soFar: Readonly<Record<string, unknown>>) => void;
}

/** A parsed model answer with its usage. `value` has passed `schema`. */
export interface LlmResponse<T> {
  value: T;
  usage: { inputTokens: number; outputTokens: number };
  finishReason: 'stop' | 'length' | 'filtered';
  model: string;
}

/** Why a model call failed. `invalid_output` means the answer did not parse against the schema. */
export type LlmErrorKind = 'timeout' | 'rate_limit' | 'auth' | 'unavailable' | 'invalid_output';

/** The only error an `LlmAdapter` throws. The message names no key and quotes no model output. */
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly retryable: boolean;

  constructor(kind: LlmErrorKind, retryable: boolean, message: string) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    this.retryable = retryable;
  }
}

/** A model provider behind Cardea's own port (D33). `generate` throws `LlmError` only. */
export interface LlmAdapter {
  readonly id: string;
  /** The model name this adapter was created with, when it names one. */
  readonly model?: string;
  /** It calls `LlmRequest.onPartial`. A wrapper that does not pass the calls on leaves this out. */
  readonly streams?: boolean;
  generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>>;
  /**
   * Gets a model that has to be loaded ready to answer, so the first turn does not wait for it.
   * Absent where there is nothing to load. It sends nothing of any conversation; a failure may be
   * ignored, because the next `generate` reports it.
   */
  warm?(signal: AbortSignal): Promise<void>;
  /**
   * The same adapter (provider, key and endpoint) with another model, for example the background brain
   * of a two-speed conversation (PANT-2904). Absent where the adapter cannot change its model.
   */
  withModel?(model: string): LlmAdapter;
}

/**
 * What the caller of an early model call is told (PANT-3435). `onDropped` gets the usage of an early call
 * nobody used, once it finished, so the conversation's budget counts it like any other call; a call
 * that failed has no usage and is not reported.
 */
export interface EarlyCall {
  onDropped(usage: { inputTokens: number; outputTokens: number }): void;
}

/**
 * A model adapter that can start a call before the turn is final (PANT-3435). `early` starts `req`
 * now; the next `generate` whose request is the same uses that answer, and any other `generate`,
 * or another `early`, drops it. Only the model call starts early: the caller acts on nothing until
 * `generate` returns. A wrapper that changes requests implements `early` by changing the request the
 * same way; a wrapper without `early` turns the feature off.
 */
export interface EarlyLlmAdapter extends LlmAdapter {
  early<T>(req: LlmRequest<T>, call: EarlyCall): void;
}

/** Whether `llm` can start a call early. */
export const startsEarly = (llm: LlmAdapter): llm is EarlyLlmAdapter =>
  typeof (llm as Partial<EarlyLlmAdapter>).early === 'function';
