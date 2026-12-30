// The models' wrapper around the Vercel AI SDK (s1-llm-ai-sdk, D29, D33); speech has its own
// (`../tts/ai-sdk-speech.ts`), and no other file imports the SDK. The
// engine and the rest of the application see only the engine's `LlmAdapter`.
//
// Structured output, never tools (D38, B5.13): the call is `generateText` (`streamText` where the first sentence
// is wanted early, PANT-4120) with `Output.object({ schema })`, no `tools` and no `toolChoice`. Each provider
// sends that as a JSON-schema response format, checked at build time against
// the pinned packages (ai 7.1.5):
//   openai             Responses API `text.format: json_schema`; strict mode is off here and
//                      for the compatible endpoint, because it needs every property required and
//                      the engine's decision schema has optional fields (the SDK validates the
//                      answer against the schema either way)
//   anthropic          `output_config.format`; `structuredOutputMode: 'outputFormat'` is pinned
//                      below because the default `auto` falls back to a forced `json` tool. It has no open
//                      objects: a `z.record` is sent as an object that can hold nothing, so a
//                      schema given to a model names its properties (PANT-2543)
//   google             `responseMimeType: application/json` with `responseJsonSchema`
//   openai-compatible  `response_format: json_schema`; needs `supportsStructuredOutputs: true`,
//                      without it the provider sends `json_object` and drops the schema
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LlmAdapter, LlmRequest, LlmResponse, Secret } from '@cardea/conversation';
import {
  APICallError,
  type FinishReason,
  generateText,
  JSONParseError,
  type LanguageModel,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  RetryError,
  streamText,
  TypeValidationError,
} from 'ai';
import { keptFetch } from '../kept-fetch.js';
import { type LlmFailure, toLlmError } from './errors.js';
import { isLoopback } from './loopback.js';
import type { LlmProviderId } from './models.js';
import { renderModelInput } from './render.js';

export type { LlmProviderId };

export interface AiSdkLlmOptions {
  providerId: LlmProviderId;
  model: string;
  /** Required for every provider but `openai-compatible`; read only when the provider is built. */
  apiKey?: Secret;
  /** `openai-compatible` only, already validated by its settings schema. */
  baseUrl?: string;
  /** Replaces the global `fetch`; tests pass a stub so nothing reaches the network. */
  fetchImpl?: typeof fetch;
}

// The SDK prints a warning on the console for every call whose reasoning setting it had to map to the nearest one the
// model has, which is every turn of a Gemini call. The mapping is what `REASONING` below asks for.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

/** Per-provider options sent with every call. They keep structured output off tools and keep data off provider storage. */
const PROVIDER_OPTIONS: Record<LlmProviderId, Record<string, Record<string, string | boolean>>> = {
  openai: { openai: { store: false, strictJsonSchema: false } },
  anthropic: { anthropic: { structuredOutputMode: 'outputFormat' } },
  google: { google: { structuredOutputs: true } },
  'openai-compatible': { openaiCompatible: { strictJsonSchema: false } },
};

/**
 * How much a model may think before it answers. Hidden reasoning counts against `maxOutputTokens` and delays the
 * reply: a Gemini model on its default spends most of a turn's tokens on it and returns half a JSON object
 * (PANT-2428). The SDK maps `none` to the least each model supports. Servers behind `openai-compatible` differ in
 * what they accept, so those get no reasoning setting.
 */
const REASONING: Record<LlmProviderId, 'none' | 'provider-default'> = {
  openai: 'none',
  anthropic: 'none',
  google: 'none',
  'openai-compatible': 'provider-default',
};

/**
 * The providers whose answer is passed on while it is written (PANT-4120). Only Google has been measured, so the
 * others answer in one piece as they always have.
 */
const STREAMS: ReadonlySet<LlmProviderId> = new Set<LlmProviderId>(['google']);

function providerModel(opts: AiSdkLlmOptions): LanguageModel {
  const apiKey = opts.apiKey?.reveal();
  const fetch = opts.fetchImpl;
  switch (opts.providerId) {
    case 'openai':
      return createOpenAI({ apiKey, fetch })(opts.model);
    case 'anthropic':
      return createAnthropic({ apiKey, fetch })(opts.model);
    case 'google':
      return createGoogleGenerativeAI({ apiKey, fetch: fetch ?? keptFetch })(opts.model);
    case 'openai-compatible':
      if (opts.baseUrl === undefined) throw new TypeError('llm.openai-compatible needs a baseUrl');
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: opts.baseUrl,
        apiKey,
        fetch,
        supportsStructuredOutputs: true,
      }).chatModel(opts.model);
  }
}

/** Builds an `LlmAdapter` for one provider and model. */
export function createAiSdkLlm(opts: AiSdkLlmOptions): LlmAdapter {
  const id = `llm.${opts.providerId}`;
  // Another model on the same provider, key and endpoint (PANT-2904: the background brain).
  const withModel = (model: string): LlmAdapter => createAiSdkLlm({ ...opts, model });
  // Without a key a provider would fall back to its environment variable; Cardea's keys come from the wizard only.
  if (opts.providerId !== 'openai-compatible' && opts.apiKey === undefined) {
    return Object.freeze({
      id,
      model: opts.model,
      generate: () => Promise.reject(toLlmError(id, { type: 'no_key' })),
      withModel,
    });
  }
  const model = providerModel(opts);
  const adapter = llmOverModel(opts.providerId, opts.model, model);
  // Only a model server on this machine loads its model on demand, and only there is an extra call free.
  const local = opts.baseUrl !== undefined && isLoopback(new URL(opts.baseUrl).hostname);
  return Object.freeze({ ...adapter, ...(local ? { warm: warmOver(id, model) } : {}), withModel });
}

/** The longest a model may take to load. Nothing waits for it but the next `warm`. */
export const WARM_TIMEOUT_MS = 120_000;

/** Asks for one token on a fixed prompt, which makes the server load the model; one request at a time. */
function warmOver(id: string, model: LanguageModel): (signal: AbortSignal) => Promise<void> {
  let running: Promise<void> | undefined;
  return (signal) => {
    running ??= (async () => {
      const deadline = AbortSignal.timeout(WARM_TIMEOUT_MS);
      try {
        const abortSignal = AbortSignal.any([signal, deadline]);
        await generateText({ model, prompt: 'Hello', maxOutputTokens: 1, maxRetries: 0, abortSignal });
      } catch (error) {
        throw toLlmError(id, classifySdkError(error, signal, deadline));
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
}

/**
 * Builds an `LlmAdapter` over an already built SDK model, with the provider's call options.
 * `createAiSdkLlm` uses it; tests pass the SDK's mock model.
 */
export function llmOverModel(providerId: LlmProviderId, modelId: string, model: LanguageModel): LlmAdapter {
  const id = `llm.${providerId}`;
  const providerOptions = PROVIDER_OPTIONS[providerId];
  const streams = STREAMS.has(providerId);
  return Object.freeze({
    id,
    model: modelId,
    ...(streams ? { streams } : {}),
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      // A cancelled call never starts, and its answer is never used, even from a model that ignores the signal.
      if (req.signal.aborted) throw toLlmError(id, { type: 'aborted' });
      const { system, messages } = renderModelInput(req);
      const deadline = AbortSignal.timeout(req.timeoutMs);
      const onPartial = streams ? req.onPartial : undefined;
      let result: Answered;
      try {
        const call: Call = {
          model,
          instructions: system,
          messages,
          output: Output.object({ schema: req.schema }),
          maxOutputTokens: req.maxOutputTokens,
          reasoning: REASONING[providerId] === 'none' ? (req.thinking ?? 'none') : REASONING[providerId],
          abortSignal: AbortSignal.any([req.signal, deadline]),
          // The engine decides about retries from `LlmError.retryable`.
          maxRetries: 0,
          providerOptions,
        };
        result = onPartial === undefined ? await generateText(call) : await streamed(call, onPartial);
      } catch (error) {
        throw toLlmError(id, classifySdkError(error, req.signal, deadline));
      }
      if (req.signal.aborted) throw toLlmError(id, { type: 'aborted' });
      // The SDK has parsed against the schema already; parsing again keeps the contract
      // (`value` has passed `schema`) independent of the SDK version.
      let parsed: ReturnType<typeof req.schema.safeParse>;
      try {
        parsed = req.schema.safeParse(result.output);
      } catch (error) {
        throw toLlmError(id, classifySdkError(error, req.signal, deadline));
      }
      if (!parsed.success) throw toLlmError(id, { type: 'invalid_output' });
      return {
        value: parsed.data,
        usage: { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0 },
        finishReason: finishReasonOf(result.finishReason),
        model: result.response.modelId || modelId,
      };
    },
  });
}

type Call = Parameters<typeof generateText>[0] & Parameters<typeof streamText>[0];

/** What the adapter reads of an answer, written in one piece or bit by bit. */
type Answered = Pick<Awaited<ReturnType<typeof generateText>>, 'output' | 'usage' | 'finishReason'> & {
  readonly response: { readonly modelId: string };
};

/** The same call, passing on the answer as far as it is written. A broken stream throws what broke it. */
async function streamed(call: Call, onPartial: NonNullable<LlmRequest<unknown>['onPartial']>): Promise<Answered> {
  let broke: { error: unknown } | undefined;
  const stream = streamText({
    ...call,
    onError: ({ error }) => {
      broke ??= { error };
    },
  });
  try {
    for await (const soFar of stream.partialOutputStream) {
      if (broke === undefined && call.abortSignal?.aborted !== true)
        onPartial(soFar as Readonly<Record<string, unknown>>);
    }
    const [output, usage, finishReason, response] = await Promise.all([
      stream.output,
      stream.usage,
      stream.finishReason,
      stream.response,
    ]);
    if (broke !== undefined) throw broke.error;
    return { output, usage, finishReason, response };
  } catch (error) {
    // The SDK reports "no output" for a stream that broke; the reason is what it told `onError`.
    const reason = broke === undefined ? error : broke.error;
    // A stream that broke off under way still has the status it began with; what went wrong is the connection.
    const underWay = APICallError.isInstance(reason) && reason.statusCode !== undefined && reason.statusCode < 400;
    throw underWay ? new TypeError('the answer broke off') : reason;
  }
}

function finishReasonOf(reason: FinishReason): LlmResponse<unknown>['finishReason'] {
  if (reason === 'length') return 'length';
  if (reason === 'content-filter') return 'filtered';
  return 'stop';
}

/** Turns whatever the SDK threw into a failure with no provider text in it. */
export function classifySdkError(error: unknown, callerSignal: AbortSignal, deadline: AbortSignal): LlmFailure {
  if (callerSignal.aborted) return { type: 'aborted' };
  if (deadline.aborted) return { type: 'timeout' };
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    return cause.statusCode === undefined ? { type: 'network' } : { type: 'http', status: cause.statusCode };
  }
  if (
    NoOutputGeneratedError.isInstance(cause) ||
    NoObjectGeneratedError.isInstance(cause) ||
    TypeValidationError.isInstance(cause) ||
    JSONParseError.isInstance(cause)
  ) {
    return { type: 'invalid_output' };
  }
  if (cause instanceof Error && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) {
    return { type: 'timeout' };
  }
  // A failed `fetch` (DNS, refused connection, reset) surfaces as a TypeError or a wrapped one.
  return { type: 'network' };
}
