import { Secret } from '@cardea/conversation';

const REDACTED = '[redacted]';
const CIRCULAR = '[circular]';

const SENSITIVE_KEYS = new Set(['authorization', 'cookie', 'body', 'rawbody', 'payload']);
const SIGNATURE_KEY = /^x-.+-signature$/i;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase()) || SIGNATURE_KEY.test(key);
}

/**
 * A copy of `value` with every Secret, credential header and body-shaped field replaced by "[redacted]".
 * Never mutates its input; a value that contains itself is cut at the repeat with "[circular]".
 */
export function redact(value: unknown): unknown {
  return walk(value, new WeakSet());
}

function walk(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value instanceof Secret) return REDACTED;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (ancestors.has(value)) return CIRCULAR;

  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => walk(item, ancestors));

    const out: Record<string, unknown> = {};
    // An Error's name, message and stack are not enumerable; keep them so the record stays useful.
    if (value instanceof Error) {
      out.name = value.name;
      out.message = value.message;
      if (value.stack !== undefined) out.stack = value.stack;
    }
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? REDACTED : walk(item, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}
