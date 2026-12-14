// Who may write to a SQLite file inside this process (PANT-2503). The service opens one file through
// several connections: the API, each webhook, a call, a meeting. SQLite lets one of them write at a time
// and node:sqlite waits for the lock without giving the process a turn, so a write that meets another
// connection's open transaction can only time out: the transaction it waits for cannot go on either, and
// every live call stands still meanwhile. So writes wait here instead, where waiting blocks nobody.
// Another process is still kept out by SQLite's own lock.
//
// Reads never wait: with the write-ahead log they see the last committed state.
import { AsyncLocalStorage } from 'node:async_hooks';

/** A write that was not made because the file is in use. Holds no path and nothing of the statement. */
export class StoreLockError extends Error {
  override readonly name = 'StoreLockError';
}

/** One transaction that has the file. */
interface Holder {
  lock: FileLock;
  /** The connection the transaction runs on. */
  db: object;
  open: boolean;
  /** The transaction this one was started in, on another file. */
  outer: Holder | undefined;
}

/** The transactions the running code is inside of. */
const inside = new AsyncLocalStorage<Holder>();

export class FileLock {
  private busy = false;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly waitMs: number) {}

  /** The open transaction on this file that the running code was called from, or undefined. */
  holder(): Holder | undefined {
    for (let at = inside.getStore(); at !== undefined; at = at.outer) if (at.lock === this && at.open) return at;
    return undefined;
  }

  /** Runs `write` once nothing else in this process writes to the file. */
  async write<T>(write: () => T): Promise<T> {
    if (this.busy) await this.turn();
    this.busy = true;
    try {
      return write();
    } finally {
      this.next();
    }
  }

  /** The same for a transaction: `body` may await, and the file stays with it until it is done. */
  async transaction<T>(db: object, body: () => Promise<T>): Promise<T> {
    if (this.busy) await this.turn();
    this.busy = true;
    const holder: Holder = { lock: this, db, open: true, outer: inside.getStore() };
    try {
      return await inside.run(holder, body);
    } finally {
      holder.open = false;
      this.next();
    }
  }

  /** Resolves when it is the caller's turn; the file is then already theirs. */
  private turn(): Promise<void> {
    return new Promise((resolve, reject) => {
      const go = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(go), 1);
        reject(new StoreLockError('the database stayed in use by another write; try again'));
      }, this.waitMs);
      this.waiting.push(go);
    });
  }

  private next(): void {
    const go = this.waiting.shift();
    // Handed on directly, so nobody who asks in between gets ahead of the queue.
    if (go === undefined) this.busy = false;
    else go();
  }
}

const locks = new Map<string, { lock: FileLock; users: number }>();

/** The lock of the file `key` names, shared by its connections; `release` is called once per `lockFor`. */
export function lockFor(key: string, waitMs: number): { lock: FileLock; release(): void } {
  const entry = locks.get(key) ?? { lock: new FileLock(waitMs), users: 0 };
  locks.set(key, entry);
  entry.users += 1;
  let released = false;
  return {
    lock: entry.lock,
    release() {
      if (released) return;
      released = true;
      entry.users -= 1;
      if (entry.users === 0) locks.delete(key);
    },
  };
}
