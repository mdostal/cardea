// A receptionist's own character: the library character its derived assistant wears (s20-character-library,
// D65, D108). The slug form is the old per-receptionist layout's interface, kept for one release as an alias
// over the library; until the migration has run, a receptionist may still have a character in
// `<home>/receptionists/<slug>/character/`, which is read as it is.
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir, parseSlug } from '../store/slug.js';
import { CHARACTER_STATES, type CharacterState } from './format.js';
import {
  backgroundId,
  backgroundOptions,
  type ImportCharacterResult,
  type InstalledCharacter,
  importIntoLibrary,
  isCharacterId,
  readCharacterDir,
  readLibraryCharacter,
  receptionistCharacterId,
  SOURCE_META_FILE,
  setReceptionistCharacter,
} from './library.js';

export {
  backgroundId,
  backgroundOptions,
  type ImportCharacterResult,
  type InstalledCharacter,
} from './library.js';

const FILE_MODE = 0o600;

/** Returns `<home>/receptionists/<slug>/character`, the old per-receptionist layout, after checking slug containment. */
export function characterDirOf(home: HomePath, slug: string): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  const dir = containedReceptionistDir(home, parsed.slug);
  if (!dir.ok) throw new Error(dir.reason);
  return join(dir.dir, 'character');
}

/**
 * Imports `sourceFolder` into the library (reusing an identical character already there) and points the
 * receptionist's derived assistant at it. The character it wore before stays in the library.
 */
export function importCharacterFromFolder(
  home: HomePath,
  slug: string,
  sourceFolder: string,
  meta: { adapter: string; source: string; now?: Date },
): ImportCharacterResult {
  characterDirOf(home, slug);
  const result = importIntoLibrary(home, sourceFolder, meta);
  if (result.ok && result.character.id !== null) setReceptionistCharacter(home, slug, result.character.id);
  return result;
}

/** Reads the character `slug`'s derived assistant wears, or returns `null` if it wears none. */
export function readInstalledCharacter(
  home: HomePath,
  slug: string,
  onImage?: (id: string, bytes: Buffer) => void,
): InstalledCharacter | null {
  const id = receptionistCharacterId(home, slug);
  if (id !== null) return readLibraryCharacter(home, id, onImage);
  return readCharacterDir(characterDirOf(home, slug), null, onImage);
}

/**
 * Reads a character by its library id, or by a receptionist slug (the character its derived assistant wears).
 * Ids and slugs never collide: an id has `_` or is `default`, which no slug may be.
 */
export function readCharacter(
  home: HomePath,
  idOrSlug: string,
  onImage?: (id: string, bytes: Buffer) => void,
): InstalledCharacter | null {
  return isCharacterId(idOrSlug)
    ? readLibraryCharacter(home, idOrSlug, onImage)
    : readInstalledCharacter(home, idOrSlug, onImage);
}

/** Takes the character off `slug`'s derived assistant. The library keeps it for anyone else wearing it. */
export function removeInstalledCharacter(home: HomePath, slug: string): { removed: boolean } {
  const legacy = characterDirOf(home, slug);
  const pointed = receptionistCharacterId(home, slug) !== null;
  const hadLegacy = existsSync(legacy);
  if (pointed) setReceptionistCharacter(home, slug, null);
  if (hadLegacy) rmSync(legacy, { recursive: true, force: true });
  return { removed: pointed || hadLegacy };
}

/** Keep the original manifest intact so even a displaced idle image stays available. */
export function placeImage(
  character: InstalledCharacter,
  state: CharacterState | 'background',
  image: string,
): boolean {
  let background = backgroundId(character, character.defaultBackground);
  if (state === 'background') {
    const value = backgroundOptions(character).find((value) => backgroundId(character, value) === image);
    if (!value) return false;
    background = image;
  } else if (!character.images.some((i) => i.id === image)) return false;
  const placements: Partial<Record<CharacterState, string>> = {};
  for (const key of CHARACTER_STATES) {
    const current = character.images.find((i) => i.path === character.manifest.states[key]);
    if (current) placements[key] = current.id;
  }
  if (state !== 'background') placements[state] = image;
  const temp = join(character.dir, `.placements-${randomUUID()}`);
  try {
    writeFileSync(temp, JSON.stringify({ ...character.source, placements, background }), {
      flag: 'wx',
      mode: FILE_MODE,
    });
    renameSync(temp, join(character.dir, SOURCE_META_FILE));
  } finally {
    rmSync(temp, { force: true });
  }
  return true;
}
