// The install-level `storage` capability contract (D59, s8-storage-destination).
// Live SQLite databases stay on this machine; a storage adapter holds files (recordings, exports,
// backups) and receives scheduled copies of the databases.

export const STORAGE_CAPABILITY = 'storage' as const;

export type StorageCategory = 'recordings' | 'exports' | 'backups';

export interface StorageEntry {
  /** Key relative to the store root, using forward slashes (e.g. "backups/2026-12-15/front-desk/cardea.db"). */
  key: string;
  /** Size in bytes. */
  size: number;
  /** Last modified timestamp (ISO 8601). */
  updatedAt: string;
}

/** One snapshot held by an adapter that keeps whole snapshots (such as `storage.restic`). */
export interface StorageSnapshot {
  /** The adapter's short id for the snapshot. */
  id: string;
  /** When it was taken (ISO 8601). */
  time: string;
}

export interface StorageAdapter {
  /** Bound owner of a dedicated folder destination. */
  readonly instanceId?: string;
  /** Stores bytes under `key`, creating intermediate paths as needed. Overwrites any existing key. */
  put(key: string, data: Uint8Array): Promise<void>;
  /** Returns the stored bytes for `key`, or `undefined` when absent. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Lists stored entries, optionally filtered by key prefix, sorted by `key` ascending. */
  list(prefix?: string): Promise<StorageEntry[]>;
  /** Removes `key` if present. Deleting a missing key is a no-op. */
  delete(key: string): Promise<void>;
  /**
   * Sends what one copy cycle put as one snapshot, for an adapter that stages files locally first
   * (`storage.restic`). Called once at the end of every cycle; absent where a `put` is already final.
   */
  commit?(): Promise<{ snapshot: string }>;
  /** The snapshots kept, newest first, for an adapter that has `commit`. */
  snapshots?(): Promise<StorageSnapshot[]>;
  /** Optional drain/cleanup hook. */
  dispose?(): Promise<void>;
}

/** Thrown when a storage key violates the safe relative key grammar. */
export class StorageKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageKeyError';
  }
}

/**
 * Validates a storage key: non-empty, relative, forward-slash separated, no `.` or `..` segments,
 * no backslashes, no NUL bytes, no leading or trailing slash.
 */
export function assertValidStorageKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0) {
    throw new StorageKeyError('Storage key must be a non-empty string.');
  }
  if (key.includes('\0')) {
    throw new StorageKeyError('Storage key must not contain NUL bytes.');
  }
  if (key.includes('\\')) {
    throw new StorageKeyError('Storage key must use forward slashes, not backslashes.');
  }
  if (key.startsWith('/') || key.endsWith('/')) {
    throw new StorageKeyError('Storage key must not start or end with a slash.');
  }
  const segments = key.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new StorageKeyError(`Storage key contains an invalid path segment: "${key}".`);
    }
  }
  return key;
}
