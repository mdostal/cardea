// The guarded public reader (R0.8, B5.18, D38, D42). Every consumer of a
// memory adapter's public entries reads them through this wrapper, so each
// gets the same treatment:
// - the memory is fetched per request through `getMemory`, never held from
//   startup, so a swapped or disposed adapter is never asked again;
// - each entry is copied field by field (only the five `PublicEntry` fields,
//   so a hostile adapter's extra field is stripped) and strict-parsed; a
//   malformed entry is dropped on its own, never the whole read;
// - a memory that is missing, throws or does not answer within
//   `PUBLIC_READER_TIMEOUT_MS` yields an empty result (fail closed), never a
//   previous adapter's data;
// - every returned entry is a fresh, frozen object, so a held reference
//   cannot change what the adapter stores.
// Exported from the optional `@cardea/conversation/public` entry only.
import type { MemoryCapability } from './contract.js';
import {
  PUBLIC_SEARCH_MAX_LIMIT,
  type PublicEntry,
  type PublicKnowledgeReader,
  parsePublicEntry,
} from './public-entry.js';

/** How long a public read may take before the guarded reader gives up and answers empty. A constant, not a setting (D38). */
export const PUBLIC_READER_TIMEOUT_MS = 2000;

/** The only fields copied from an adapter's entry before the strict parse. */
const ENTRY_FIELDS = ['id', 'kind', 'title', 'body', 'updated_at'] as const satisfies readonly (keyof PublicEntry)[];

const TIMED_OUT = Symbol('timed out');
type TimedOut = typeof TIMED_OUT;

/** Runs `read`, answering `TIMED_OUT` when it throws or takes longer than the timeout. */
async function withinTimeout<T>(read: () => Promise<T>): Promise<T | TimedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TimedOut>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), PUBLIC_READER_TIMEOUT_MS);
  });
  try {
    // A read that throws synchronously or rejects fails closed the same way.
    const attempt = Promise.resolve()
      .then(read)
      .catch((): TimedOut => TIMED_OUT);
    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A frozen copy of `value` holding only the `PublicEntry` fields, or `undefined` when it is not a valid entry. */
function guardEntry(value: unknown): PublicEntry | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  try {
    const picked: Record<string, unknown> = {};
    for (const field of ENTRY_FIELDS) {
      // Own data properties only: an inherited field or a getter is not an entry field.
      const descriptor = Object.getOwnPropertyDescriptor(value, field);
      if (descriptor !== undefined && 'value' in descriptor) picked[field] = descriptor.value;
    }
    return parsePublicEntry(picked);
  } catch {
    // A proxy that throws on inspection is a malformed entry.
    return undefined;
  }
}

/** What the guard needs of a memory: its public reader and nothing else. */
export type PublicSource = Pick<MemoryCapability, 'public'>;

/** The adapter's public reader, fetched fresh for this one request. */
async function currentReader(
  getMemory: () => Promise<PublicSource | undefined>,
): Promise<PublicKnowledgeReader | undefined> {
  const memory = await getMemory();
  return memory?.public();
}

/**
 * A `PublicKnowledgeReader` over whatever memory `getMemory` returns at the time of each call.
 * It strict-parses, strips extra fields, clones and freezes every entry, and fails closed to an
 * empty answer when the memory is missing, throws or does not answer within `PUBLIC_READER_TIMEOUT_MS`.
 * `search` is always there and answers empty when the memory has none.
 */
export function guardedPublicReader(
  getMemory: () => Promise<PublicSource | undefined>,
): Required<PublicKnowledgeReader> {
  const guardList = (raw: unknown): readonly PublicEntry[] => {
    if (raw === TIMED_OUT || !Array.isArray(raw)) return Object.freeze([]);
    const entries: PublicEntry[] = [];
    const seen = new Set<string>();
    for (const item of Array.prototype.slice.call(raw) as unknown[]) {
      const entry = guardEntry(item);
      if (entry === undefined || seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push(entry);
    }
    return Object.freeze(entries);
  };

  const list = async (): Promise<readonly PublicEntry[]> =>
    guardList(
      await withinTimeout(async () => {
        const reader = await currentReader(getMemory);
        return reader === undefined ? [] : await reader.list();
      }),
    );

  const search = async (query: string, opts?: { limit?: number }): Promise<readonly PublicEntry[]> => {
    if (typeof query !== 'string') return Object.freeze([]);
    const wanted = opts?.limit ?? PUBLIC_SEARCH_MAX_LIMIT;
    const limit = Number.isFinite(wanted)
      ? Math.min(Math.max(1, Math.trunc(wanted)), PUBLIC_SEARCH_MAX_LIMIT)
      : PUBLIC_SEARCH_MAX_LIMIT;
    const entries = guardList(
      await withinTimeout(async () => {
        const reader = await currentReader(getMemory);
        return reader?.search === undefined ? [] : await reader.search(query, { limit });
      }),
    );
    // An adapter that answers with more than it was asked for is cut to the limit.
    return entries.length <= limit ? entries : Object.freeze(entries.slice(0, limit));
  };

  const get = async (id: string): Promise<PublicEntry | undefined> => {
    if (typeof id !== 'string') return undefined;
    const raw = await withinTimeout(async () => {
      const reader = await currentReader(getMemory);
      return reader === undefined ? undefined : await reader.get(id);
    });
    if (raw === TIMED_OUT) return undefined;
    const entry = guardEntry(raw);
    // An adapter that answers with a different entry than the one asked for answers nothing.
    return entry?.id === id ? entry : undefined;
  };

  return Object.freeze({ list, get, search });
}
