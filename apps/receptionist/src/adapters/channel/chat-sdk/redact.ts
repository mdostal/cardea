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

/** How Slack spells a refusal. Its client puts any other answer there as it came: a page of a proxy, say. */
const SLACK_REFUSAL = /^[a-z][a-z0-9_]*$/;

/** Slack's own failures: it says of these that part of the work may have been done. */
const HALF_DONE = new Set(['fatal_error', 'internal_error', 'service_unavailable', 'request_timeout']);

interface Failure {
  readonly name?: string;
  readonly code?: unknown;
  readonly cause?: { readonly code?: unknown };
  /** Discord's answer, under the SDK's own error. */
  readonly originalError?: { readonly status?: unknown };
  /** Slack: the status of an answer that was not one of its own, or the error of the connection. */
  readonly statusCode?: unknown;
  readonly original?: { readonly code?: unknown };
  readonly data?: { readonly error?: unknown };
}

/** The platform read the message and said no. A 408 or a 5xx says nothing about what was done with it. */
const refusedBy = (status: unknown) => typeof status === 'number' && status >= 400 && status < 500 && status !== 408;

/** A failed delivery without its secrets: `NotSentError` when the message surely did not go out. */
export function deliveryError(err: unknown, secrets: readonly (string | undefined)[]): Error {
  const clean = sanitizeError(err, secrets);
  const { name, code, cause, originalError, statusCode, original, data } = (err ?? {}) as Failure;
  const refused =
    err instanceof NotSentError ||
    refusedBy(originalError?.status ?? statusCode) ||
    [name, code, cause?.code, original?.code].some((known) => typeof known === 'string' && REFUSED.has(known));
  // Not an answer of Slack's at all: nobody can say what was done with the message.
  const garbled =
    code === 'slack_webapi_platform_error' && !(typeof data?.error === 'string' && SLACK_REFUSAL.test(data.error));
  return refused && !garbled && !HALF_DONE.has(String(data?.error)) ? new NotSentError(clean.message) : clean;
}
