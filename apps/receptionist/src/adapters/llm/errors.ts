// Maps a failed model call to the engine's `LlmError` (s1-llm-ai-sdk). The
// wrapper (`ai-sdk.ts`) classifies what the SDK threw into an `LlmFailure`;
// this file turns that into a fixed message. Messages are built from the
// provider id and the failure only, never from the error, the request, the
// model output or the key, so none of those can reach a log.
import { LlmError } from '@cardea/conversation';

/** What went wrong, as the wrapper saw it. No field carries provider text. */
export type LlmFailure =
  | { type: 'http'; status: number }
  | { type: 'network' }
  | { type: 'timeout' }
  | { type: 'aborted' }
  | { type: 'invalid_output' }
  | { type: 'no_key' };

/** Builds the `LlmError` for one failure of the given adapter. */
export function toLlmError(adapterId: string, failure: LlmFailure): LlmError {
  switch (failure.type) {
    case 'http':
      return fromStatus(adapterId, failure.status);
    case 'network':
      return new LlmError('unavailable', true, `${adapterId}: the provider could not be reached`);
    case 'timeout':
      return new LlmError('timeout', true, `${adapterId}: the model did not answer in time`);
    case 'aborted':
      return new LlmError('timeout', false, `${adapterId}: the model call was cancelled`);
    case 'invalid_output':
      return new LlmError('invalid_output', true, `${adapterId}: the model answer did not match the expected shape`);
    case 'no_key':
      return new LlmError('auth', false, `${adapterId}: no API key is set; run \`cardea init\` to enter one`);
  }
}

function fromStatus(adapterId: string, status: number): LlmError {
  if (status === 401 || status === 403) {
    return new LlmError('auth', false, `${adapterId}: the provider rejected the API key (HTTP ${status})`);
  }
  if (status === 429) {
    return new LlmError(
      'rate_limit',
      true,
      `${adapterId}: the provider is limiting this key, or its account has no credit left (HTTP 429)`,
    );
  }
  if (status === 408) {
    return new LlmError('timeout', true, `${adapterId}: the provider timed out (HTTP 408)`);
  }
  if (status === 402) {
    return new LlmError('auth', false, `${adapterId}: the provider wants a payment for this key (HTTP 402)`);
  }
  if (status === 404) {
    return new LlmError('invalid_output', false, `${adapterId}: the provider has no such model or address (HTTP 404)`);
  }
  if (status >= 500) {
    return new LlmError('unavailable', true, `${adapterId}: the provider is unavailable (HTTP ${status})`);
  }
  // Google answers an invalid key this way, and not with 401.
  if (status === 400 && adapterId === 'llm.google') {
    return new LlmError(
      'invalid_output',
      false,
      `${adapterId}: the provider refused the request, as it also does for an invalid API key (HTTP 400)`,
    );
  }
  // Any other 4xx is a request the provider will not accept as sent (a schema it cannot
  // follow); retrying it does not help, and the engine treats it like an unusable answer.
  return new LlmError('invalid_output', false, `${adapterId}: the provider refused the request (HTTP ${status})`);
}
