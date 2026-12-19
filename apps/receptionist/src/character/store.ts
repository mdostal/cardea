// Per-receptionist character storage under `<home>/receptionists/<slug>/character/` (s9-character-format, D65).
// Copies validated files on import so later edits to the source folder do nothing until imported again.
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CharacterSourceMeta } from '../contracts/character.js';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir, parseSlug } from '../store/slug.js';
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

const SOURCE_META_FILE = 'source.json';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Returns `<home>/receptionists/<slug>/character` after checking slug containment. */
export function characterDirOf(home: HomePath, slug: string): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  const dir = containedReceptionistDir(home, parsed.slug);
  if (!dir.ok) throw new Error(dir.reason);
  return join(dir.dir, 'character');
}

export interface InstalledCharacter {
  dir: string;
  manifest: CharacterManifest;
  fallbacks: OptionalCharacterState[];
  images: ValidatedImage[];
  wiki: ValidatedWikiPage[];
  models: ValidatedModel[];
  defaultBackground: string;
  source: CharacterSourceMeta;
}

export type ImportCharacterResult =
  { ok: true; character: InstalledCharacter } | { ok: false; errors: CharacterValidationIssue[] };

/**
 * Validates `sourceFolder`, refuses a character that may not be placed on a receptionist (an unconsented
 * likeness or a licence without live-agent use, PANT-2894), and copies `character.yaml` plus every validated image into
 * `<home>/receptionists/<slug>/character/`. Replaces any previous character atomically.
 */
export function importCharacterFromFolder(
  home: HomePath,
  slug: string,
  sourceFolder: string,
  meta: { adapter: string; source: string; now?: Date },
): ImportCharacterResult {
  const validation = validateCharacterFolder(sourceFolder);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors };
  }
  const refusals = placementRefusals(validation.manifest);
  if (refusals.length > 0) {
    return { ok: false, errors: refusals };
  }

  const targetDir = characterDirOf(home, slug);
  const parentDir = dirname(targetDir);
  mkdirSync(parentDir, { recursive: true, mode: DIR_MODE });

  const stagingDir = join(parentDir, `.character-staging-${process.pid}-${Date.now()}`);
  mkdirSync(stagingDir, { recursive: true, mode: DIR_MODE });

  try {
    const srcRoot = resolve(sourceFolder);
    copyFileSync(join(srcRoot, 'character.yaml'), join(stagingDir, 'character.yaml'));

    for (const img of validation.images) {
      const dest = join(stagingDir, img.path);
      mkdirSync(dirname(dest), { recursive: true, mode: DIR_MODE });
      copyFileSync(join(srcRoot, img.path), dest);
    }

    for (const page of validation.wiki) {
      const dest = join(stagingDir, page.path);
      mkdirSync(dirname(dest), { recursive: true, mode: DIR_MODE });
      copyFileSync(join(srcRoot, page.path), dest);
    }

    for (const model of validation.models) {
      const dest = join(stagingDir, model.path);
      mkdirSync(dirname(dest), { recursive: true, mode: DIR_MODE });
      copyFileSync(join(srcRoot, model.path), dest);
    }

    const sourceMeta: CharacterSourceMeta = {
      adapter: meta.adapter,
      source: meta.source,
      imported_at: (meta.now ?? new Date()).toISOString(),
    };
    writeFileSync(join(stagingDir, SOURCE_META_FILE), `${JSON.stringify(sourceMeta, null, 2)}\n`, {
      mode: FILE_MODE,
    });

    if (existsSync(targetDir)) {
      rmSync(targetDir, { recursive: true, force: true });
    }
    renameSync(stagingDir, targetDir);

    return {
      ok: true,
      character: {
        dir: targetDir,
        manifest: validation.manifest,
        fallbacks: validation.fallbacks,
        images: validation.images,
        wiki: validation.wiki,
        models: validation.models,
        defaultBackground: validation.defaultBackground,
        source: sourceMeta,
      },
    };
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }
}

/** Reads the installed character of `slug`, or returns `null` if none is installed. */
export function readInstalledCharacter(
  home: HomePath,
  slug: string,
  onImage?: (id: string, bytes: Buffer) => void,
): InstalledCharacter | null {
  const dir = characterDirOf(home, slug);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return null;

  const validation = validateCharacterFolder(dir, onImage);
  if (!validation.ok) return null;

  let source: CharacterSourceMeta = {
    adapter: 'character.local',
    source: 'local',
    imported_at: '',
  };
  const metaPath = join(dir, SOURCE_META_FILE);
  if (existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<CharacterSourceMeta> & {
        background?: string;
        placements?: Partial<Record<CharacterState, string>>;
      };
      if (parsed.background) {
        const selected = backgroundOptions(validation).find(
          (value) => backgroundId(validation, value) === parsed.background,
        );
        if (selected) validation.defaultBackground = selected;
      }
      // Only IDs of images validated in this import can override a state.
      for (const state of CHARACTER_STATES) {
        const id = parsed.placements?.[state];
        if (!id) continue;
        const image = validation.images.find((i) => i.id === id);
        if (image) validation.manifest.states[state] = image.path;
      }
      if (typeof parsed.adapter === 'string' && typeof parsed.source === 'string') {
        source = {
          adapter: parsed.adapter,
          source: parsed.source,
          imported_at: typeof parsed.imported_at === 'string' ? parsed.imported_at : '',
        };
      }
    } catch {
      // Keep fallback meta if source.json is unreadable.
    }
  }

  return {
    dir,
    manifest: validation.manifest,
    fallbacks: fallbackStatesOf(validation.manifest),
    images: validation.images,
    wiki: validation.wiki,
    models: validation.models,
    defaultBackground: validation.defaultBackground,
    source,
  };
}

/** Removes the installed character of `slug`, if any. */
export function removeInstalledCharacter(home: HomePath, slug: string): { removed: boolean } {
  const dir = characterDirOf(home, slug);
  if (!existsSync(dir)) return { removed: false };
  rmSync(dir, { recursive: true, force: true });
  return { removed: true };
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
