// Moves the old per-receptionist characters into the install's library (PANT-3378, s20-character-library).
//
// Each `<home>/receptionists/<slug>/character/` is copied into `<home>/characters/<id>/`; identical ones
// (the same files and placements) become one library character. Then each receptionist's pointer is written
// and each stored assistant's `character_of` (a receptionist) becomes `character` (that receptionist's library
// id), and a marker in the registry records that it ran. The old directories move to
// `<home>/characters/.before-library/` only after that, and stay there until the next release.
//
// A run that stops halfway leaves the old layout working: nothing old is touched until the library copies and
// pointers are in place, the registry changes commit together with the marker, and a receptionist without a
// pointer still reads its old directory. Running it again after the marker changes nothing.
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import {
  adoptIntoLibrary,
  LIBRARY_BACKUP_DIR,
  libraryRoot,
  readCharacterDir,
  receptionistCharacterId,
  receptionistSlugs,
  setReceptionistCharacter,
} from './library.js';
import { characterDirOf } from './store.js';

/** The registry `meta` key the migration sets once it has run. */
export const CHARACTER_LIBRARY_MARKER = 'character_library';

export interface CharacterLibraryMigration {
  /** False when it had already run. */
  ran: boolean;
  /** Each receptionist's library character after the run. */
  receptionists: Record<string, string>;
  /** Stored assistants that wore a receptionist's character, and the library id they wear now. */
  assistants: Record<string, string | null>;
}

/** Whether the migration has run on this registry. */
export async function characterLibraryMigrated(store: Store): Promise<boolean> {
  const row = await store.get<{ value: string }>('select value from meta where key = ?', [CHARACTER_LIBRARY_MARKER]);
  return row !== undefined;
}

/** Runs the migration once per install; afterwards it returns at once. `store` is the migrated registry. */
export async function migrateCharacterLibrary(
  home: HomePath,
  store: Store,
  now = new Date(),
): Promise<CharacterLibraryMigration> {
  const nothing = { ran: false, receptionists: {}, assistants: {} };
  if (await characterLibraryMigrated(store)) return nothing;
  const legacy: string[] = [];
  const result = await store.transaction(async (tx): Promise<CharacterLibraryMigration> => {
    if (await characterLibraryMigrated(tx)) return nothing;
    // 1. The library: copy each old character in, reusing an identical one.
    const ids = new Map<string, string>();
    for (const slug of receptionistSlugs(home)) {
      const pointed = receptionistCharacterId(home, slug);
      if (pointed !== null) ids.set(slug, pointed);
      const dir = characterDirOf(home, slug);
      if (!existsSync(dir)) continue;
      legacy.push(slug);
      if (pointed !== null) continue;
      const character = readCharacterDir(dir, null);
      // One that no longer validates is not worn now either; it only goes to the backup.
      if (character === null) continue;
      ids.set(slug, adoptIntoLibrary(home, dir, character.source.adapter === 'default'));
    }
    // 2. The pointers: each receptionist's own (derived) assistant, then each stored assistant.
    for (const [slug, id] of ids) {
      if (receptionistCharacterId(home, slug) !== id) setReceptionistCharacter(home, slug, id);
    }
    const assistants: Record<string, string | null> = {};
    const rows = await tx.all<{ slug: string; character_of: string }>(
      'select slug, character_of from assistants where character_of is not null order by slug',
    );
    for (const row of rows) {
      const id = ids.get(row.character_of) ?? null;
      assistants[row.slug] = id;
      await tx.run('update assistants set character = ?, character_of = null where slug = ?', [id, row.slug]);
    }
    await tx.run('insert into meta (key, value) values (?, ?)', [CHARACTER_LIBRARY_MARKER, now.toISOString()]);
    return { ran: true, receptionists: Object.fromEntries(ids), assistants };
  });
  // 3. The backup of the old layout, once nothing reads it any more.
  for (const slug of legacy) {
    const from = characterDirOf(home, slug);
    const to = join(libraryRoot(home), LIBRARY_BACKUP_DIR, 'receptionists', slug, 'character');
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    renameSync(from, to);
  }
  return result;
}
