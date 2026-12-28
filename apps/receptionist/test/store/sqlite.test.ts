import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { BUSY_TIMEOUT_MS, openSqlite, openStore } from '../../src/store/sqlite.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('openSqlite', () => {
  it('reports sqlite version and FTS5', () => {
    const db = openSqlite(':memory:');
    try {
      expect(db.sqliteVersion).toMatch(/^3\.\d+\.\d+/);
      expect(db.hasFts5).toBe(true);
    } finally {
      db.close();
    }
  });

  it('creates and queries an FTS5 virtual table', () => {
    const db = openSqlite(':memory:');
    try {
      db.exec('create virtual table notes using fts5(text)');
      db.prepare('insert into notes (text) values (?)').run('the caller asked about Tuesday');
      const rows = db.prepare('select text from notes where notes match ?').all('tuesday');
      expect(rows).toEqual([{ text: 'the caller asked about Tuesday' }]);
    } finally {
      db.close();
    }
  });

  it('opens a file database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-sqlite-'));
    scratch.push(dir);
    const db = openSqlite(join(dir, 'test.db'));
    try {
      db.exec('create table t (x integer)');
      db.prepare('insert into t (x) values (?)').run(7);
      expect(db.prepare('select x from t').get()).toEqual({ x: 7 });
    } finally {
      db.close();
    }
  });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-store-'));
  scratch.push(dir);
  return dir;
}

describe('openStore', () => {
  it('creates the file 0600 and sets WAL, busy_timeout and foreign_keys', async () => {
    const path = join(scratchDir(), 'x.db');
    const store = await openStore(path);
    try {
      await store.exec('create table t (x integer)');
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(`${path}-wal`).mode & 0o777).toBe(0o600);
      expect(await store.get('pragma journal_mode')).toEqual({ journal_mode: 'wal' });
      expect(await store.get('pragma foreign_keys')).toEqual({ foreign_keys: 1 });
      expect(await store.get('pragma busy_timeout')).toEqual({ timeout: BUSY_TIMEOUT_MS });
    } finally {
      await store.close();
    }
  });

  it('stamps application_id on a new file and refuses a mismatch', async () => {
    const path = join(scratchDir(), 'x.db');
    await (await openStore(path, { applicationId: 7 })).close();
    await (await openStore(path, { applicationId: 7 })).close();
    await expect(openStore(path, { applicationId: 8 })).rejects.toMatchObject({ code: 'wrong_application_id' });
  });

  it('refuses a symlink', async () => {
    const dir = scratchDir();
    writeFileSync(join(dir, 'real.db'), '');
    symlinkSync(join(dir, 'real.db'), join(dir, 'link.db'));
    await expect(openStore(join(dir, 'link.db'))).rejects.toMatchObject({ code: 'not_a_file' });
  });

  it('commits, rolls back, nests and serialises transactions', async () => {
    const store = await openStore(':memory:');
    try {
      await store.exec('create table t (x integer)');
      await store.transaction((tx) => tx.run('insert into t values (1)'));
      await expect(
        store.transaction(async (tx) => {
          await tx.run('insert into t values (2)');
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      await store.transaction(async (tx) => {
        await tx.run('insert into t values (3)');
        await expect(
          tx.transaction(async (inner) => {
            await inner.run('insert into t values (4)');
            throw new Error('inner');
          }),
        ).rejects.toThrow('inner');
      });
      expect(await store.all('select x from t order by x')).toEqual([{ x: 1 }, { x: 3 }]);

      // A call made while a transaction is open waits for it instead of joining it.
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let leaked: () => Promise<unknown> = async () => undefined;
      const tx = store.transaction(async (t) => {
        leaked = () => t.run('insert into t values (9)');
        await t.run('insert into t values (5)');
        await gate;
        throw new Error('abort');
      });
      const outside = store.run('insert into t values (6)');
      release();
      await expect(tx).rejects.toThrow('abort');
      await outside;
      expect(await store.all('select x from t order by x')).toEqual([{ x: 1 }, { x: 3 }, { x: 6 }]);
      await expect(leaked()).rejects.toThrow(/closed/);
    } finally {
      await store.close();
    }
    await expect(store.get('select 1')).rejects.toThrow(/closed/);
  });
});

describe('node:sqlite containment (D13)', () => {
  it('only store/sqlite.ts imports node:sqlite', () => {
    const srcDirs = ['apps/receptionist/src', 'packages/conversation/src'].map((dir) => join(repoRoot, dir));
    const importers = srcDirs
      .flatMap((dir) => listSourceFiles(dir))
      .filter((file) =>
        collectModuleReferences(parseFile(file)).some((ref) => ref.specifier.replace(/^node:/, '') === 'sqlite'),
      )
      .map((file) => relative(repoRoot, file));
    expect(importers).toEqual([join('apps', 'receptionist', 'src', 'store', 'sqlite.ts')]);
  });
});
