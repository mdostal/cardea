// PANT-3378 (s20-character-library): the move from one character per receptionist to one library per install.
// S20.50: two receptionists wearing the same imported character end up with one library copy, and both their
// own assistants point at it. S20.51: running it again changes nothing. A run that stops before it records
// itself leaves the old layout working, and the next run finishes it.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readAssistants } from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import {
  CHARACTER_ID_PATTERN,
  LIBRARY_BACKUP_DIR,
  libraryRoot,
  listLibrary,
  receptionistCharacterId,
  SOURCE_META_FILE,
} from '../../src/character/library.js';
import {
  CHARACTER_LIBRARY_MARKER,
  characterLibraryMigrated,
  migrateCharacterLibrary,
} from '../../src/character/library-migration.js';
import { characterDirOf, readInstalledCharacter } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';
import { settingsHome } from '../settings/helpers.js';
import { testHomeRoot } from '../support/test-home.js';

/** A character folder as `character.local` imports it: the default's files under another name. */
function importedFolder(name: string): string {
  const dir = join(mkdtempSync(join(testHomeRoot(), 'character-')), 'folder');
  cpSync(defaultCharacterDir(), dir, { recursive: true });
  const yaml = join(dir, 'character.yaml');
  writeFileSync(yaml, readFileSync(yaml, 'utf8').replace(/^name: .*$/m, `name: ${name}`));
  return dir;
}

/** Writes the old layout: the character copied into `receptionists/<slug>/character/` with its source. */
function wearOld(home: HomePath, slug: string, folder: string, importedAt: string): void {
  const dir = characterDirOf(home, slug);
  cpSync(folder, dir, { recursive: true });
  writeFileSync(
    join(dir, SOURCE_META_FILE),
    JSON.stringify({ adapter: 'character.local', source: folder, imported_at: importedAt }),
  );
}

async function registry(home: HomePath): Promise<Store> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  await migrate(store, REGISTRY_MIGRATIONS);
  return store;
}

/** An install from before the library: studio and desk wear the same imported character, Ada wears studio's. */
async function oldInstall() {
  const h = await settingsHome();
  await h.add('desk');
  const folder = importedFolder('Juniper');
  // Imported at different times: the same character all the same.
  wearOld(h.home, 'studio', folder, '2026-11-01T00:00:00.000Z');
  wearOld(h.home, 'desk', folder, '2026-11-02T00:00:00.000Z');
  const store = await registry(h.home);
  try {
    await store.run('delete from meta where key = ?', [CHARACTER_LIBRARY_MARKER]);
    for (const [slug, of] of [
      ['ada', 'studio'],
      ['bo', 'desk'],
    ]) {
      await store.run(
        'insert into assistants (slug, name, personality_json, character_of, created_at, updated_at) values (?, ?, ?, ?, ?, ?)',
        [slug, slug, '{}', of, 1, 1],
      );
    }
  } finally {
    await store.close();
  }
  return h;
}

async function migrateOnce(home: HomePath) {
  const store = await registry(home);
  try {
    return await migrateCharacterLibrary(home, store);
  } finally {
    await store.close();
  }
}

/** Every file under the library and the receptionists, with its content, and the assistant rows. */
async function snapshot(home: HomePath) {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (!name.endsWith('.db') && !name.includes('.db-'))
        files[relative(home, path)] = readFileSync(path, 'base64');
    }
  };
  walk(libraryRoot(home));
  walk(join(home, 'receptionists'));
  const store = await registry(home);
  try {
    const rows = await store.all('select slug, character, character_of from assistants order by slug');
    return { files, rows };
  } finally {
    await store.close();
  }
}

describe('character library migration (PANT-3378)', () => {
  it('S20.50: two receptionists wearing the same imported character share one library copy', async () => {
    const h = await oldInstall();
    const result = await migrateOnce(h.home);

    expect(result.ran).toBe(true);
    const library = listLibrary(h.home);
    expect(library).toHaveLength(1);
    const [id] = library;
    expect(id).toMatch(CHARACTER_ID_PATTERN);
    expect(id).not.toBe('default');
    expect(result.receptionists).toEqual({ desk: id, studio: id });
    expect(result.assistants).toEqual({ ada: id, bo: id });

    // Both receptionists' own assistants point at it, and so do the stored ones that wore theirs.
    expect(receptionistCharacterId(h.home, 'studio')).toBe(id);
    expect(receptionistCharacterId(h.home, 'desk')).toBe(id);
    const { assistants } = await readAssistants(h.home);
    expect(Object.fromEntries(assistants.map((a) => [a.slug, a.character]))).toEqual({
      ada: id,
      bo: id,
      desk: id,
      studio: id,
    });
    expect(readInstalledCharacter(h.home, 'desk')?.manifest.name).toBe('Juniper');

    // The old layout is kept aside, not read any more.
    for (const slug of ['studio', 'desk']) {
      expect(existsSync(characterDirOf(h.home, slug))).toBe(false);
      const kept = join(libraryRoot(h.home), LIBRARY_BACKUP_DIR, 'receptionists', slug, 'character');
      expect(existsSync(join(kept, 'character.yaml'))).toBe(true);
    }
  });

  it('S20.51: running it again changes nothing', async () => {
    const h = await oldInstall();
    await migrateOnce(h.home);
    const before = await snapshot(h.home);

    expect(await migrateOnce(h.home)).toEqual({ ran: false, receptionists: {}, assistants: {} });
    // Reading the assistants runs it on every open of the registry: still nothing.
    await readAssistants(h.home);
    expect(await snapshot(h.home)).toEqual(before);
  });

  it('leaves the old layout working when it stops halfway, and the next run finishes it', async () => {
    const h = await oldInstall();
    const store = await registry(h.home);
    try {
      // The library and the pointers are written, then the run dies before the registry commits.
      const stopping = Object.create(store) as Store;
      stopping.transaction = (fn) =>
        store.transaction(async (tx) => {
          await fn(tx);
          throw new Error('stopped');
        });
      await expect(migrateCharacterLibrary(h.home, stopping)).rejects.toThrow('stopped');
      expect(await characterLibraryMigrated(store)).toBe(false);
      const row = await store.get<{ character_of: string | null }>(
        'select character_of from assistants where slug = ?',
        ['ada'],
      );
      expect(row?.character_of).toBe('studio');
    } finally {
      await store.close();
    }
    // Nothing old was touched: the old directories are there, and every receptionist still has its character.
    expect(existsSync(join(characterDirOf(h.home, 'studio'), 'character.yaml'))).toBe(true);
    expect(readInstalledCharacter(h.home, 'studio')?.manifest.name).toBe('Juniper');
    expect(readInstalledCharacter(h.home, 'desk')?.manifest.name).toBe('Juniper');

    const result = await migrateOnce(h.home);
    expect(result.ran).toBe(true);
    const library = listLibrary(h.home);
    expect(library).toHaveLength(1);
    expect(result.assistants).toEqual({ ada: library[0], bo: library[0] });
    expect(existsSync(characterDirOf(h.home, 'studio'))).toBe(false);
  });
});
