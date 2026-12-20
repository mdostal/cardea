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
