import { Secret } from '@cardea/conversation';

const REDACTED = '[redacted]';
const CIRCULAR = '[circular]';

const CREDENTIAL_KEYS: ReadonlySet<string> = new Set(['authorization', 'cookie']);
const SENSITIVE_KEYS: ReadonlySet<string> = new Set([...CREDENTIAL_KEYS, 'body', 'rawbody', 'payload']);
const SIGNATURE_KEY = /^x-.+-signature$/i;

const sensitiveIn =
  (keys: ReadonlySet<string>) =>
  (key: string): boolean =>
    keys.has(key.toLowerCase()) || SIGNATURE_KEY.test(key);
const isSensitiveKey = sensitiveIn(SENSITIVE_KEYS);
const isCredentialKey = sensitiveIn(CREDENTIAL_KEYS);

/**
 * A copy of `value` with every Secret, credential header and body-shaped field replaced by "[redacted]".
 * Never mutates its input; a value that contains itself is cut at the repeat with "[circular]".
 */
export function redact(value: unknown): unknown {
  return walk(value, new WeakSet(), isSensitiveKey);
}

/**
 * A copy of `value` with every Secret and credential header replaced by "[redacted]", for an input that
 * is kept to be applied later: a pending approval (D41) stores the exact text the person approved, so a
 * field named `body` (a knowledge entry's text, PANT-3524) is kept as it is.
 */
export function redactSecrets(value: unknown): unknown {
  return walk(value, new WeakSet(), isCredentialKey);
}

function walk(value: unknown, ancestors: WeakSet<object>, sensitive: (key: string) => boolean): unknown {
  if (value instanceof Secret) return REDACTED;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (ancestors.has(value)) return CIRCULAR;

  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => walk(item, ancestors, sensitive));

    const out: Record<string, unknown> = {};
    // An Error's name, message and stack are not enumerable; keep them so the record stays useful.
    if (value instanceof Error) {
      out.name = value.name;
      out.message = value.message;
      if (value.stack !== undefined) out.stack = value.stack;
    }
    for (const [key, item] of Object.entries(value)) {
      out[key] = sensitive(key) ? REDACTED : walk(item, ancestors, sensitive);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}
