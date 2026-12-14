import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FileLock, StoreLockError } from '../../src/store/file-lock.js';
import { clearWriteAheadLog, isStoreFailure, openStore, type Store } from '../../src/store/sqlite.js';

const dir = mkdtempSync(join(tmpdir(), 'cardea-locks-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let files = 0;

/** Two connections of this process on one new file holding the table `t`. */
async function withTwo(use: (a: Store, b: Store, path: string) => Promise<void>): Promise<void> {
  const path = join(dir, `two-${files++}.db`);
  const a = await openStore(path);
  const b = await openStore(path);
  try {
    await a.exec('create table t (who text, n integer)');
    await use(a, b, path);
  } finally {
    await a.close();
    await b.close();
  }
}

describe('writes of one process to one file', () => {
  it('two connections of one process never block each other', async () => {
    await withTwo(async (a, b) => {
      let longestStall = 0;
      let last = performance.now();
      const heartbeat = setInterval(() => {
        longestStall = Math.max(longestStall, performance.now() - last);
        last = performance.now();
      }, 5);
      const transaction = (store: Store, who: string, n: number) =>
        store.transaction(async (tx) => {
          await tx.run('insert into t values (?, ?)', [who, n]);
          await pause(5);
          await tx.run('insert into t values (?, ?)', [who, n]);
        });
      const work: Promise<unknown>[] = [];
      for (let n = 0; n < 10; n++) {
        work.push(transaction(a, 'a', n), transaction(b, 'b', n));
        work.push(a.run('insert into t values (?, ?)', ['a1', n]), b.run('insert into t values (?, ?)', ['b1', n]));
      }
      await Promise.all(work);
      clearInterval(heartbeat);
      // SQLite's own wait would take its five seconds, and nothing else in the process would move. How
      // long it all took says nothing: on a busy host the disk alone can take longer than that.
      expect(longestStall).toBeLessThan(1500);
      const rows = await a.all('select who, count(*) as c from t group by who order by who');
      expect(rows).toEqual([
        { who: 'a', c: 20 },
        { who: 'a1', c: 10 },
        { who: 'b', c: 20 },
        { who: 'b1', c: 10 },
      ]);
    });
  });

  it('a read does not wait for the transaction of another connection', async () => {
    await withTwo(async (a, b) => {
      await a.transaction(async (tx) => {
        await tx.run("insert into t values ('a', 1)");
        // Also from within that transaction, and it sees only what is committed.
        expect(await b.get('select count(*) as c from t')).toEqual({ c: 0 });
      });
      expect(await b.get('select count(*) as c from t')).toEqual({ c: 1 });
    });
  });

  it("a write from inside another connection's transaction fails at once", async () => {
    await withTwo(async (a, b) => {
      const started = performance.now();
      await a.transaction(async (tx) => {
        await tx.run("insert into t values ('a', 1)");
        const refused = /inside a transaction, another connection cannot write/;
        await expect(b.run("insert into t values ('b', 1)")).rejects.toThrow(refused);
        await expect(b.exec("insert into t values ('b', 1)")).rejects.toThrow(refused);
        await expect(b.transaction(async () => undefined)).rejects.toThrow(refused);
        // The store itself would wait for the transaction that is waiting for it.
        await expect(a.run("insert into t values ('a', 2)")).rejects.toThrow(/use the handle it was given/);
        await expect(a.get('select 1')).rejects.toThrow(/use the handle it was given/);
      });
      expect(performance.now() - started).toBeLessThan(1000);
      // The transaction was not harmed, and the refused connection works again.
      await b.run("insert into t values ('b', 2)");
      expect(await b.all('select who, n from t')).toEqual([
        { who: 'a', n: 1 },
        { who: 'b', n: 2 },
      ]);
    });
  });

  it('work started in a transaction may write once that transaction is over', async () => {
    await withTwo(async (a, b) => {
      let later: Promise<unknown> = Promise.resolve();
      await a.transaction(async () => {
        later = pause(20).then(() => b.run("insert into t values ('b', 1)"));
      });
      await later;
      expect(await a.get('select count(*) as c from t')).toEqual({ c: 1 });
    });
  });

  it('a transaction on one file may write to another file', async () => {
    await withTwo(async (a) => {
      await withTwo(async (other) => {
        await a.transaction(async (tx) => {
          await other.run("insert into t values ('other', 1)");
          await other.transaction(async (inner) => {
            await inner.run("insert into t values ('other', 2)");
            await expect(a.run("insert into t values ('a', 1)")).rejects.toThrow(StoreLockError);
          });
          await tx.run("insert into t values ('a', 1)");
        });
        expect(await other.get('select count(*) as c from t')).toEqual({ c: 2 });
      });
    });
  });

  it('a failed write or transaction gives the file back', async () => {
    await withTwo(async (a, b) => {
      await expect(a.run('insert into missing values (1)')).rejects.toSatisfy(isStoreFailure);
      await expect(
        a.transaction(async () => {
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      await b.run("insert into t values ('b', 1)");
      expect(await a.get('select count(*) as c from t')).toEqual({ c: 1 });
    });
  });

  it('the write-ahead log is emptied beside another connection', async () => {
    await withTwo(async (a, b) => {
      await a.run("insert into t values ('a', 1)");
      const open = b.transaction(async (tx) => {
        await tx.run("insert into t values ('b', 1)");
        await pause(30);
      });
      expect(await clearWriteAheadLog(a)).toBe(true);
      await open;
      expect(await a.get('pragma busy_timeout')).toEqual({ timeout: 5000 });
    });
  });
});

describe('FileLock', () => {
  it('gives up after the wait it was given, and goes on with the next in line', async () => {
    const lock = new FileLock(20);
    let release: () => void = () => undefined;
    const held = lock.transaction({}, () => new Promise<void>((resolve) => (release = resolve)));
    await expect(lock.write(() => 'too late')).rejects.toThrow(StoreLockError);
    const next = lock.write(() => 'in turn');
    release();
    await held;
    expect(await next).toBe('in turn');
    expect(await lock.write(() => 'free')).toBe('free');
  });
});
