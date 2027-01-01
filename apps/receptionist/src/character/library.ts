// One library of characters per install, under `<home>/characters/<id>/` (s20-character-library, D65, D108).
//
// A character is look, voice and capped manner text; it holds no knowledge (D10, D58). Assistants wear a
// character by its id; a receptionist's own character is the one its derived assistant wears, recorded as a
// pointer file in the receptionist's directory. Ids are generated here, never taken from imported text, and
// an import identical to a character already in the library (same files, same placements) reuses its id.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { CharacterSourceMeta } from '../contracts/character.js';
import type { CharacterManner, CharacterPersonaConfig } from '../contracts/screening.js';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir, parseSlug, RESERVED_SLUG_PREFIX, receptionistsEntries } from '../store/slug.js';
import {
  CHARACTER_DEFAULT_BACKGROUND,
  CHARACTER_STATES,
  type CharacterManifest,
  type CharacterState,
  type CharacterValidationIssue,
  fallbackStatesOf,
  isHexColor,
  type OptionalCharacterState,
  placementRefusals,
  type ValidatedImage,
  type ValidatedModel,
  type ValidatedWikiPage,
  validateCharacterFolder,
} from './format.js';
import { MANNER_FILE } from './manner.js';

export const SOURCE_META_FILE = 'source.json';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** The bundled Doorway Voice character, once imported; it cannot be removed. */
export const DEFAULT_CHARACTER_ID = 'default';
/** `default`, or `chr_` and 16 hex digits. Slugs have no `_`, so an id is never a receptionist slug. */
export const CHARACTER_ID_PATTERN = /^(?:default|chr_[0-9a-f]{16})$/;
/** The file in a receptionist's directory naming the character its derived assistant wears. */
export const RECEPTIONIST_CHARACTER_FILE = 'character-ref.json';
/** Where the migration keeps the old per-receptionist layout until the next release. */
export const LIBRARY_BACKUP_DIR = '.before-library';

export function newCharacterId(): string {
  return `chr_${randomBytes(8).toString('hex')}`;
}

export function isCharacterId(value: string): boolean {
  return CHARACTER_ID_PATTERN.test(value);
}

/** `<home>/characters`. */
export function libraryRoot(home: HomePath): string {
  return join(home, 'characters');
}

/** `<home>/characters/<id>`, after checking the id. */
export function libraryDirOf(home: HomePath, id: string): string {
  if (!isCharacterId(id)) throw new Error(`${JSON.stringify(id)} is not a character id.`);
  return join(libraryRoot(home), id);
}

export interface InstalledCharacter {
  /** Its library id; null for a character still in the old per-receptionist layout. */
  id: string | null;
  dir: string;
  manifest: CharacterManifest;
  fallbacks: OptionalCharacterState[];
  images: ValidatedImage[];
  wiki: ValidatedWikiPage[];
  models: ValidatedModel[];
  /** Its picture face's files (`picture-face/`), when it has a good one (PANT-4773). */
  pictureFace?: { files: string[]; bytes: number };
  defaultBackground: string;
  source: CharacterSourceMeta;
  /** The parts of its manner (`manner.json`), when it has any. */
  manner?: CharacterManner;
}

/** What a character gives the conversation: its persona with the parts of its manner. */
export function personaOfCharacter(
  character: Pick<InstalledCharacter, 'manifest' | 'manner'> | null | undefined,
): CharacterPersonaConfig | undefined {
  const persona = character?.manifest.persona as CharacterPersonaConfig | undefined;
  if (character?.manner === undefined) return persona;
  return { ...persona, manner: character.manner };
}

export type ImportCharacterResult =
  { ok: true; character: InstalledCharacter } | { ok: false; errors: CharacterValidationIssue[] };

interface StoredChoices {
  background?: string;
  placements?: Partial<Record<CharacterState, string>>;
}

function readSourceJson(dir: string): (Partial<CharacterSourceMeta> & StoredChoices) | undefined {
  const path = join(dir, SOURCE_META_FILE);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Partial<CharacterSourceMeta> & StoredChoices;
  } catch {
    return undefined;
  }
}

/** The credit and licence kept in `source.json`, when both are well formed (PANT-3535). */
function creditOf(parsed: Partial<CharacterSourceMeta>): Pick<CharacterSourceMeta, 'credit' | 'licence'> {
  const out: Pick<CharacterSourceMeta, 'credit' | 'licence'> = {};
  if (typeof parsed.credit === 'string') out.credit = parsed.credit;
  const licence = parsed.licence;
  if (licence && typeof licence.name === 'string' && typeof licence.url === 'string') {
    out.licence = { name: licence.name, url: licence.url };
  }
  return out;
}

/** Only offer manifest backgrounds and plain palette colours. Keep file paths local. */
export function backgroundOptions({ manifest }: Pick<InstalledCharacter, 'manifest'>): string[] {
  return [
    ...new Set([
      ...Object.values(manifest.backgrounds ?? {}),
      ...Object.values(manifest.palette ?? {}),
      manifest.palette?.background ?? CHARACTER_DEFAULT_BACKGROUND,
    ]),
  ];
}

export function backgroundId(character: Pick<InstalledCharacter, 'images'>, value: string): string {
  if (isHexColor(value)) return value;
  const image = character.images.find((i) => i.path === value);
  if (!image) throw new Error('Invalid background');
  return image.id;
}

/** Reads one character directory with its stored placements and background, or null when it is not valid. */
export function readCharacterDir(
  dir: string,
  id: string | null,
  onImage?: (id: string, bytes: Buffer) => void,
): InstalledCharacter | null {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return null;
  const validation = validateCharacterFolder(dir, onImage, { keepWithoutManner: true });
  if (!validation.ok) return null;

  let source: CharacterSourceMeta = { adapter: 'character.local', source: 'local', imported_at: '' };
  const parsed = readSourceJson(dir);
  if (parsed !== undefined) {
    if (parsed.background) {
      const selected = backgroundOptions(validation).find(
        (value) => backgroundId(validation, value) === parsed.background,
      );
      if (selected) validation.defaultBackground = selected;
    }
    // Only IDs of images validated in this import can override a state.
    for (const state of CHARACTER_STATES) {
      const imageId = parsed.placements?.[state];
      if (!imageId) continue;
      const image = validation.images.find((i) => i.id === imageId);
      if (image) validation.manifest.states[state] = image.path;
    }
    if (typeof parsed.adapter === 'string' && typeof parsed.source === 'string') {
      source = {
        adapter: parsed.adapter,
        source: parsed.source,
        imported_at: typeof parsed.imported_at === 'string' ? parsed.imported_at : '',
        ...creditOf(parsed),
      };
    }
  }

  return {
    id,
    dir,
    manifest: validation.manifest,
    fallbacks: fallbackStatesOf(validation.manifest),
    images: validation.images,
    wiki: validation.wiki,
    models: validation.models,
    ...(validation.pictureFace === undefined ? {} : { pictureFace: validation.pictureFace }),
    defaultBackground: validation.defaultBackground,
    source,
    ...(validation.manner === undefined ? {} : { manner: validation.manner }),
  };
}

function filesUnder(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(root, path));
    else if (entry.isFile()) out.push(relative(root, path).split(sep).join('/'));
  }
  return out.sort();
}

/**
 * What makes two characters the same: every file but `source.json` (where and when it came from), plus the
 * placements and background chosen for it. Two receptionists that imported the same character and placed it
 * the same way hash alike.
 */
export function contentHashOf(dir: string): string {
  const hash = createHash('sha256');
  for (const file of filesUnder(dir)) {
    if (file === SOURCE_META_FILE) continue;
    hash.update(`${file}\0`);
    hash.update(
      createHash('sha256')
        .update(readFileSync(join(dir, file)))
        .digest('hex'),
    );
    hash.update('\0');
  }
  const meta = readSourceJson(dir);
  const placements = meta?.placements ?? {};
  const sorted = Object.fromEntries(
    Object.entries(placements)
      .filter(([, v]) => typeof v === 'string')
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  hash.update(JSON.stringify({ placements: sorted, background: meta?.background ?? null }));
  return hash.digest('hex');
}

/** The ids in the library, sorted. */
export function listLibrary(home: HomePath): string[] {
  const root = libraryRoot(home);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isCharacterId(e.name))
    .map((e) => e.name)
    .sort();
}

/** The library character with this id, or null when there is none (or it no longer validates). */
export function readLibraryCharacter(
  home: HomePath,
  id: string,
  onImage?: (id: string, bytes: Buffer) => void,
): InstalledCharacter | null {
  if (!isCharacterId(id)) return null;
  return readCharacterDir(libraryDirOf(home, id), id, onImage);
}

/** The library character whose content hashes to `hash`, if any. */
export function findByContent(home: HomePath, hash: string): string | undefined {
  return listLibrary(home).find((id) => contentHashOf(libraryDirOf(home, id)) === hash);
}

function stagingDir(home: HomePath): string {
  const root = libraryRoot(home);
  mkdirSync(root, { recursive: true, mode: DIR_MODE });
  const dir = join(root, `.staging-${randomUUID()}`);
  mkdirSync(dir, { mode: DIR_MODE });
  return dir;
}

/** Puts a filled staging directory at `id`, replacing what was there, or drops it for an identical one. */
function commit(home: HomePath, staging: string, id: string): void {
  const target = libraryDirOf(home, id);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
}

/**
 * Validates `sourceFolder`, refuses a character that may not be placed on an assistant (an unconsented
 * likeness or a licence without live-agent use, PANT-2894), and copies `character.yaml`, `manner.json` and every
 * validated file into the library. `id` replaces that character in place (a refresh); otherwise an identical character
 * already in the library is reused, and a new one gets a generated id (`default` for the bundled one).
 */
export function importIntoLibrary(
  home: HomePath,
  sourceFolder: string,
  meta: { adapter: string; source: string; now?: Date } & Pick<CharacterSourceMeta, 'credit' | 'licence'>,
  opts: { id?: string } = {},
): ImportCharacterResult {
  const validation = validateCharacterFolder(sourceFolder);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  const refusals = placementRefusals(validation.manifest);
  if (refusals.length > 0) return { ok: false, errors: refusals };

  const staging = stagingDir(home);
  try {
    const srcRoot = resolve(sourceFolder);
    copyFileSync(join(srcRoot, 'character.yaml'), join(staging, 'character.yaml'));
    if (validation.manner !== undefined) copyFileSync(join(srcRoot, MANNER_FILE), join(staging, MANNER_FILE));
    for (const file of [
      ...validation.images,
      ...validation.wiki,
      ...validation.models,
      ...(validation.pictureFace?.files ?? []).map((path) => ({ path })),
    ]) {
      const dest = join(staging, file.path);
      mkdirSync(dirname(dest), { recursive: true, mode: DIR_MODE });
      copyFileSync(join(srcRoot, file.path), dest);
    }
    const sourceMeta: CharacterSourceMeta = {
      adapter: meta.adapter,
      source: meta.source,
      imported_at: (meta.now ?? new Date()).toISOString(),
      ...creditOf(meta),
    };
    writeFileSync(join(staging, SOURCE_META_FILE), `${JSON.stringify(sourceMeta, null, 2)}\n`, { mode: FILE_MODE });

    let id = opts.id;
    if (id === undefined) {
      const same = findByContent(home, contentHashOf(staging));
      const existing = same === undefined ? null : readLibraryCharacter(home, same);
      if (existing !== null && same !== undefined)
        return { ok: true, character: keepCredit(home, same, existing, meta) };
      id =
        meta.adapter === 'default' && !existsSync(libraryDirOf(home, DEFAULT_CHARACTER_ID))
          ? DEFAULT_CHARACTER_ID
          : newCharacterId();
    }
    commit(home, staging, id);
    const stored = readLibraryCharacter(home, id);
    if (stored === null) throw new Error('The imported character did not read back.');
    return { ok: true, character: stored };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * An identical character already in the library is reused; a credit taken with this import is written to it
 * when it has none, so the maker's credit is never lost to the reuse (PANT-3535).
 */
function keepCredit(
  home: HomePath,
  id: string,
  existing: InstalledCharacter,
  meta: Pick<CharacterSourceMeta, 'credit' | 'licence'>,
): InstalledCharacter {
  const credit = creditOf(meta);
  if (credit.credit === undefined || existing.source.credit !== undefined) return existing;
  const path = join(libraryDirOf(home, id), SOURCE_META_FILE);
  const stored = readSourceJson(libraryDirOf(home, id)) ?? {};
  writeFileSync(path, `${JSON.stringify({ ...stored, ...credit }, null, 2)}\n`, { mode: FILE_MODE });
  return readLibraryCharacter(home, id) ?? existing;
}

/**
 * Copies a character directory as it is (its `source.json` and placements included) into the library, for
 * the migration. An identical character already there is reused. Returns the id.
 */
export function adoptIntoLibrary(home: HomePath, dir: string, preferDefault: boolean): string {
  const same = findByContent(home, contentHashOf(dir));
  if (same !== undefined) return same;
  const staging = stagingDir(home);
  try {
    for (const file of filesUnder(dir)) {
      const dest = join(staging, file);
      mkdirSync(dirname(dest), { recursive: true, mode: DIR_MODE });
      copyFileSync(join(dir, file), dest);
    }
    const id =
      preferDefault && !existsSync(libraryDirOf(home, DEFAULT_CHARACTER_ID)) ? DEFAULT_CHARACTER_ID : newCharacterId();
    commit(home, staging, id);
    return id;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Deletes one library character. The caller checks that nobody wears it. */
export function deleteFromLibrary(home: HomePath, id: string): boolean {
  const dir = libraryDirOf(home, id);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

function receptionistDir(home: HomePath, slug: string): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  const dir = containedReceptionistDir(home, parsed.slug);
  if (!dir.ok) throw new Error(dir.reason);
  return dir.dir;
}

/** The character a receptionist's derived assistant wears, or null when it has none in the library. */
export function receptionistCharacterId(home: HomePath, slug: string): string | null {
  const path = join(receptionistDir(home, slug), RECEPTIONIST_CHARACTER_FILE);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { character?: unknown };
    return typeof parsed.character === 'string' && isCharacterId(parsed.character) ? parsed.character : null;
  } catch {
    return null;
  }
}

/** Points a receptionist's derived assistant at a library character, or at none. */
export function setReceptionistCharacter(home: HomePath, slug: string, id: string | null): void {
  const dir = receptionistDir(home, slug);
  const path = join(dir, RECEPTIONIST_CHARACTER_FILE);
  if (id === null) {
    rmSync(path, { force: true });
    return;
  }
  if (!isCharacterId(id)) throw new Error(`${JSON.stringify(id)} is not a character id.`);
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  const temp = join(dir, `.${RECEPTIONIST_CHARACTER_FILE}-${randomUUID()}`);
  try {
    writeFileSync(temp, `${JSON.stringify({ character: id })}\n`, { flag: 'wx', mode: FILE_MODE });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** The receptionist directories of this install, by slug (work directories left out). */
export function receptionistSlugs(home: HomePath): string[] {
  return receptionistsEntries(home)
    .filter(({ name, stat }) => stat.isDirectory() && !name.startsWith(RESERVED_SLUG_PREFIX) && parseSlug(name).ok)
    .map(({ name }) => name);
}

/** The receptionists whose own (derived) assistant wears `id`. */
export function receptionistsWearing(home: HomePath, id: string): string[] {
  return receptionistSlugs(home).filter((slug) => receptionistCharacterId(home, slug) === id);
}
