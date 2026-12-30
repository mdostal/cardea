// What keeps a token out of every log and error this boundary lets through: an error from the SDK or
// the network is rebuilt with each known secret taken out of it, and without its cause or stack.

import { NotSentError } from '../../../contracts/send-approvals.js';

/** Scrubs any known secret values from an error message so tokens never leak into logs or errors. */
export function redactSecrets(message: string, secrets: readonly (string | undefined)[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function sanitizeError(err: unknown, secrets: readonly (string | undefined)[]): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const clean = new Error(redactSecrets(raw, secrets));
  clean.name = err instanceof Error ? err.name : 'Error';
  return clean;
}

/** What the platforms' SDKs throw when the platform answered with a refusal, or was never reached. */
const REFUSED = new Set([
  'AuthenticationError',
  'PermissionError',
  'ResourceNotFoundError',
  'ValidationError',
  'AdapterRateLimitError',
  'slack_webapi_platform_error',
  'slack_webapi_rate_limited_error',
  'ECONNREFUSED',
  'ENOTFOUND',
]);

/** A failed delivery without its secrets: `NotSentError` when the message surely did not go out. */
export function deliveryError(err: unknown, secrets: readonly (string | undefined)[]): Error {
  const clean = sanitizeError(err, secrets);
  const { name, code, cause } = (err ?? {}) as { name?: string; code?: string; cause?: { code?: string } };
  return [name, code, cause?.code].some((known) => known !== undefined && REFUSED.has(known))
    ? new NotSentError(clean.message)
    : clean;
}
