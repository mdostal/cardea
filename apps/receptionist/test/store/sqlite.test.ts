import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openSqlite } from '../../src/store/sqlite.js';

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
