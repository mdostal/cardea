// The embeddings capability contract (m6-embeddings): text in, numbers out.
// Used by `recall` to find earlier conversations by meaning alongside word search.
// Provider error text is untrusted external data and never appears in `EmbeddingsError.message`.

export const EMBEDDINGS_CAPABILITY = 'embeddings' as const;

export type EmbeddingsErrorCode = 'no_key' | 'http' | 'network' | 'timeout' | 'aborted' | 'invalid_output';

export class EmbeddingsError extends Error {
  override readonly name = 'EmbeddingsError';
  readonly adapterId: string;
  readonly code: EmbeddingsErrorCode;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    adapterId: string,
    code: EmbeddingsErrorCode,
    message: string,
    opts?: { retryable?: boolean; status?: number },
  ) {
    super(message);
    this.adapterId = adapterId;
    this.code = code;
    this.retryable = opts?.retryable ?? false;
    if (opts?.status !== undefined) this.status = opts.status;
  }
}

export interface EmbeddingsRequest {
  /** One or more passages or queries to embed. */
  readonly texts: readonly string[];
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal;
  /** Optional per-call timeout in milliseconds. */
  readonly timeoutMs?: number;
}

export interface EmbeddingsResponse {
  /** One vector per input text, in the same order. */
  readonly vectors: readonly Float32Array[];
  /** Model identifier that produced these vectors. */
  readonly model: string;
  /** Vector length (0 when `texts` was empty). */
  readonly dimensions: number;
}

export interface EmbeddingsAdapter {
  /** Adapter id, e.g. `embeddings.google`. */
  readonly id: string;
  /** Configured model name, used to detect model changes that invalidate stored vectors. */
  readonly model: string;
  /** Turns texts into dense vectors. Rejects with `EmbeddingsError` on failure. */
  embed(req: EmbeddingsRequest): Promise<EmbeddingsResponse>;
}
