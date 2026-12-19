// Who answers a mail thread (PANT-2937, plan G24). Cardea keeps one owner per connection and thread
// in the receptionist's own file: `cardea` (the receptionist may draft), `other_tool` (another
// product answers it) or `operator` (the operator answers it). A thread with no row is Cardea's. A
// thread where the operator sent mail that Cardea did not draft is marked `operator` when it is
// first seen (`detected`); only the operator, at the terminal (D41), or a later dispatch changes an
// owner after that. A channel reads an owner and publishes each change once, as `thread.owner_changed`
// on the session of the next message in that thread. Nothing here holds what a party wrote.
import type { Store } from '../store/sqlite.js';

export const THREAD_OWNERS = ['cardea', 'other_tool', 'operator'] as const;
export type ThreadOwner = (typeof THREAD_OWNERS)[number];
export const THREAD_OWNER_SOURCES = ['detected', 'operator', 'dispatch'] as const;
export type ThreadOwnerSource = (typeof THREAD_OWNER_SOURCES)[number];

/** A Gmail thread id, or another platform's: letters, digits, `_` and `-`. */
export const THREAD_ID = /^[A-Za-z0-9_-]{1,200}$/;

export interface ThreadOwnerRow {
  connection: string;
  thread: string;
  owner: ThreadOwner;
  set_by: ThreadOwnerSource;
  changed_at: string;
}

/** An owner change not yet published on the thread's session. */
export interface OwnerChange {
  owner: ThreadOwner;
  from: ThreadOwner | 'none';
  by: ThreadOwnerSource;
}

const COLUMNS = 'connection, thread, owner, set_by, changed_at';

export function getThreadOwner(store: Store, connection: string, thread: string) {
  return store.get<ThreadOwnerRow>(`SELECT ${COLUMNS} FROM thread_owners WHERE connection=? AND thread=?`, [
    connection,
    thread,
  ]);
}

export function listThreadOwners(store: Store, connection?: string, limit = 200) {
  return connection === undefined
    ? store.all<ThreadOwnerRow>(`SELECT ${COLUMNS} FROM thread_owners ORDER BY changed_at DESC LIMIT ?`, [limit])
    : store.all<ThreadOwnerRow>(
        `SELECT ${COLUMNS} FROM thread_owners WHERE connection=? ORDER BY changed_at DESC LIMIT ?`,
        [connection, limit],
      );
}

/** Sets an owner; `changed` is false when it already was that owner. */
export async function setThreadOwner(
  store: Store,
  input: { connection: string; thread: string; owner: ThreadOwner; by: ThreadOwnerSource; at?: Date },
): Promise<{ changed: boolean; from: ThreadOwner | 'none' }> {
  return store.transaction(async (tx) => {
    const before = await getThreadOwner(tx, input.connection, input.thread);
    if (before?.owner === input.owner) return { changed: false, from: before.owner };
    await tx.run(
      `INSERT INTO thread_owners(connection, thread, owner, set_by, changed_at) VALUES (?,?,?,?,?)
       ON CONFLICT(connection, thread) DO UPDATE SET owner=excluded.owner, set_by=excluded.set_by, changed_at=excluded.changed_at`,
      [input.connection, input.thread, input.owner, input.by, (input.at ?? new Date()).toISOString()],
    );
    return { changed: true, from: before?.owner ?? 'none' };
  });
}

/** What a channel may do with the owners of its own connection, and nothing of another's. */
export interface ThreadOwners {
  /** When a dispatch handed this thread to Cardea, for detecting conflicting sends. */
  dispatchedAt?(thread: string): Promise<number | undefined>;
  get(thread: string): Promise<ThreadOwner | undefined>;
  /** Marks an unowned thread as found; an owner that is already set is kept. */
  detect(thread: string, owner: ThreadOwner): Promise<ThreadOwner>;
  /** The change to publish for `thread`, once: after this call it is no longer pending. */
  announce(thread: string): Promise<OwnerChange | undefined>;
}

export function threadOwners(store: Store, connection: string): ThreadOwners {
  return {
    async dispatchedAt(thread) {
      const row = await getThreadOwner(store, connection, thread);
      return row?.set_by === 'dispatch' && row.owner === 'cardea' ? Date.parse(row.changed_at) : undefined;
    },
    async get(thread) {
      return (await getThreadOwner(store, connection, thread))?.owner;
    },
    async detect(thread, owner) {
      await store.run(
        `INSERT OR IGNORE INTO thread_owners(connection, thread, owner, set_by, changed_at) VALUES (?,?,?,'detected',?)`,
        [connection, thread, owner, new Date().toISOString()],
      );
      return (await getThreadOwner(store, connection, thread))?.owner ?? owner;
    },
    async announce(thread) {
      return store.transaction(async (tx) => {
        const row = await tx.get<{ owner: ThreadOwner; set_by: ThreadOwnerSource; announced: ThreadOwner | null }>(
          'SELECT owner, set_by, announced FROM thread_owners WHERE connection=? AND thread=?',
          [connection, thread],
        );
        if (row === undefined || row.owner === row.announced) return undefined;
        await tx.run('UPDATE thread_owners SET announced=? WHERE connection=? AND thread=?', [
          row.owner,
          connection,
          thread,
        ]);
        return { owner: row.owner, from: row.announced ?? 'none', by: row.set_by };
      });
    },
  };
}

/** The same port over memory, for a channel run with no receptionist file (the conformance suite). */
export function memoryThreadOwners(): ThreadOwners {
  const rows = new Map<string, { owner: ThreadOwner; by: ThreadOwnerSource; announced?: ThreadOwner }>();
  return {
    async get(thread) {
      return rows.get(thread)?.owner;
    },
    async detect(thread, owner) {
      if (!rows.has(thread)) rows.set(thread, { owner, by: 'detected' });
      return rows.get(thread)?.owner ?? owner;
    },
    async announce(thread) {
      const row = rows.get(thread);
      if (row === undefined || row.owner === row.announced) return undefined;
      const from = row.announced ?? 'none';
      row.announced = row.owner;
      return { owner: row.owner, from, by: row.by };
    },
  };
}
