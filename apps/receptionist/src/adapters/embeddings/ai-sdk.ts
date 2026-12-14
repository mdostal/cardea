// Embeddings wrapper around the Vercel AI SDK (m6-embeddings, D29, D33).
// Wraps `embedMany` for `google`, `openai` and `openai-compatible` (covering local Ollama).
// Provider error text is untrusted external data and is never copied into `EmbeddingsError`.
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { Secret } from '@cardea/conversation';
import { APICallError, type EmbeddingModel, embedMany, RetryError } from 'ai';
import {
  type EmbeddingsAdapter,
  EmbeddingsError,
  type EmbeddingsRequest,
  type EmbeddingsResponse,
} from '../../contracts/embeddings.js';
import type { EmbeddingsProviderId } from './models.js';

export type { EmbeddingsProviderId };

export interface AiSdkEmbeddingsOptions {
  providerId: EmbeddingsProviderId;
  model: string;
  /** Required for `google` and `openai`; optional for `openai-compatible`. */
  apiKey?: Secret;
  /** `openai-compatible` only, validated by its settings schema. */
  baseUrl?: string;
  /** Replaces the global `fetch`; tests pass a stub so nothing reaches the network. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function providerEmbeddingModel(opts: AiSdkEmbeddingsOptions): EmbeddingModel {
  const apiKey = opts.apiKey?.reveal();
  const fetch = opts.fetchImpl;
  switch (opts.providerId) {
    case 'openai':
      return createOpenAI({ apiKey, fetch }).textEmbeddingModel(opts.model);
    case 'google':
      return createGoogleGenerativeAI({ apiKey, fetch }).textEmbeddingModel(opts.model);
    case 'openai-compatible':
      if (opts.baseUrl === undefined) throw new TypeError('embeddings.openai-compatible needs a baseUrl');
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: opts.baseUrl,
        apiKey,
        fetch,
      }).textEmbeddingModel(opts.model);
  }
}

function classifyError(
  adapterId: string,
  error: unknown,
  callerSignal?: AbortSignal,
  deadline?: AbortSignal,
): EmbeddingsError {
  if (callerSignal?.aborted) {
    return new EmbeddingsError(adapterId, 'aborted', `${adapterId}: request aborted`, { retryable: false });
  }
  if (deadline?.aborted) {
    return new EmbeddingsError(adapterId, 'timeout', `${adapterId}: request timed out`, { retryable: true });
  }
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    const status = cause.statusCode;
    if (status === undefined) {
      return new EmbeddingsError(adapterId, 'network', `${adapterId}: network error`, { retryable: true });
    }
    const retryable = status === 408 || status === 429 || status >= 500;
    return new EmbeddingsError(adapterId, 'http', `${adapterId}: provider returned HTTP ${status}`, {
      retryable,
      status,
    });
  }
  if (cause instanceof Error && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) {
    return new EmbeddingsError(adapterId, 'timeout', `${adapterId}: request timed out`, { retryable: true });
  }
  return new EmbeddingsError(adapterId, 'network', `${adapterId}: network error`, { retryable: true });
}

function toFloat32Vectors(adapterId: string, expected: number, raw: readonly number[][]): Float32Array[] {
  if (raw.length !== expected) {
    throw new EmbeddingsError(adapterId, 'invalid_output', `${adapterId}: vector count mismatch`, { retryable: false });
  }
  const dimensions = raw[0]?.length ?? 0;
  if (dimensions === 0) {
    throw new EmbeddingsError(adapterId, 'invalid_output', `${adapterId}: empty embedding vector`, {
      retryable: false,
    });
  }
  const out: Float32Array[] = [];
  for (const row of raw) {
    if (row.length !== dimensions) {
      throw new EmbeddingsError(adapterId, 'invalid_output', `${adapterId}: inconsistent vector dimensions`, {
        retryable: false,
      });
    }
    const vec = new Float32Array(dimensions);
    for (let i = 0; i < dimensions; i++) {
      const v = row[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new EmbeddingsError(adapterId, 'invalid_output', `${adapterId}: non-finite vector value`, {
          retryable: false,
        });
      }
      vec[i] = v;
    }
    out.push(vec);
  }
  return out;
}

/** Builds an `EmbeddingsAdapter` for one provider and model. */
export function createAiSdkEmbeddings(opts: AiSdkEmbeddingsOptions): EmbeddingsAdapter {
  const id = `embeddings.${opts.providerId}`;
  const modelKey = `${id}:${opts.model}`;
  if (opts.providerId !== 'openai-compatible' && opts.apiKey === undefined) {
    return Object.freeze({
      id,
      model: modelKey,
      embed: () =>
        Promise.reject(new EmbeddingsError(id, 'no_key', `${id}: no API key is configured`, { retryable: false })),
    });
  }
  const sdkModel = providerEmbeddingModel(opts);
  return Object.freeze({
    id,
    model: modelKey,
    async embed(req: EmbeddingsRequest): Promise<EmbeddingsResponse> {
      if (req.signal?.aborted) {
        throw new EmbeddingsError(id, 'aborted', `${id}: request aborted`, { retryable: false });
      }
      if (req.texts.length === 0) {
        return { vectors: [], model: modelKey, dimensions: 0 };
      }
      const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const deadline = AbortSignal.timeout(timeoutMs);
      const abortSignal = req.signal ? AbortSignal.any([req.signal, deadline]) : deadline;
      let raw: number[][];
      try {
        const result = await embedMany({
          model: sdkModel,
          values: [...req.texts],
          maxRetries: 0,
          abortSignal,
        });
        raw = result.embeddings;
      } catch (error) {
        throw classifyError(id, error, req.signal, deadline);
      }
      if (req.signal?.aborted) {
        throw new EmbeddingsError(id, 'aborted', `${id}: request aborted`, { retryable: false });
      }
      const vectors = toFloat32Vectors(id, req.texts.length, raw);
      return {
        vectors,
        model: modelKey,
        dimensions: vectors[0]?.length ?? 0,
      };
    },
  });
}
