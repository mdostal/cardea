// PANT-3656: the parts of a character's manner live in `manner.json` beside `character.yaml`, travel with the package
// everywhere it goes, and never cost an older release the character.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createLocalCharacterAdapter } from '../../src/adapters/character/local.js';
import {
  CharacterManifestSchema,
  CharacterPersonaSchema,
  validateCharacterFolder,
} from '../../src/character/format.js';
import {
  adoptIntoLibrary,
  contentHashOf,
  deleteFromLibrary,
  importIntoLibrary,
  libraryDirOf,
  personaOfCharacter,
  readLibraryCharacter,
  setReceptionistCharacter,
} from '../../src/character/library.js';
import { MANNER_CAPS, MANNER_FILE, parseManner } from '../../src/character/manner.js';
import { readInstalledCharacter } from '../../src/character/store.js';
import { untrustedPaths } from '../../src/control/untrusted.js';
import type { HomePath } from '../../src/home/resolve.js';
import { backupReceptionist, restoreReceptionist } from '../../src/lifecycle/backup-restore.js';
import { copyTreeNoSymlinks } from '../../src/lifecycle/paths.js';
import { characterShowOperation } from '../../src/operations/ops/character.js';
import { settingsHome } from '../settings/helpers.js';
import { MANNER, mannerFolder } from '../support/manner.js';
import { testHomeRoot } from '../support/test-home.js';

const META = { adapter: 'character.local', source: 'test' };
const scratch = (name: string) => mkdtempSync(join(testHomeRoot(), name));

function imported(home: HomePath, folder = mannerFolder()) {
  const result = importIntoLibrary(home, folder, META);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.character;
}

describe('an older release', () => {
  it('reads character.yaml with a schema that did not change, and never sees the manner', () => {
    // The fields every release since the live-agent pack knows. A new one here would blank the character on a rollback.
    expect(Object.keys(CharacterPersonaSchema.shape).sort()).toEqual([
      'automated_line',
      'bio',
      'boundaries',
      'chattiness',
      'decline',
      'greeting',
      'handoff',
      'role',
      'sample_lines',
      'tone',
    ]);
    expect(Object.keys(CharacterManifestSchema.shape)).not.toContain('manner');
    expect(CharacterPersonaSchema.safeParse({ tone: 'warm', traits: ['kind'] }).success).toBe(false);

    const home = scratch('home-') as HomePath;
    const { dir } = imported(home);
    // What the older release does with the stored package: parse this one file, strictly.
    const old = CharacterManifestSchema.safeParse(parse(readFileSync(join(dir, 'character.yaml'), 'utf8')));
    expect(old.success).toBe(true);
    expect(readFileSync(join(dir, 'character.yaml'), 'utf8')).not.toContain('Quack');
  });
});

describe('the package carries its manner', () => {
  it('through validation, the local adapter, import, the hash, adoption, a copy and deletion', async () => {
    const home = scratch('home-') as HomePath;
    const folder = mannerFolder();
    const prepared = await createLocalCharacterAdapter().prepareFolder({ folder });
    expect(prepared.validation).toMatchObject({ ok: true, manner: MANNER });
    const character = imported(home, folder);
    expect(character.manner).toEqual(MANNER);
    expect(personaOfCharacter(character)).toEqual({ ...character.manifest.persona, manner: MANNER });

    // The same face with another manner is another character; an identical one is kept once.
    expect(imported(home, folder).id).toBe(character.id);
    expect(imported(home, mannerFolder({ ...MANNER, humor: 'None.' })).id).not.toBe(character.id);

    const copy = join(scratch('copy-'), 'character');
    copyTreeNoSymlinks(character.dir, copy);
    expect(contentHashOf(copy)).toBe(contentHashOf(character.dir));
    const other = scratch('other-') as HomePath;
    expect(readLibraryCharacter(other, adoptIntoLibrary(other, copy, false))?.manner).toEqual(MANNER);

    expect(deleteFromLibrary(home, character.id as string)).toBe(true);
    expect(existsSync(libraryDirOf(home, character.id as string))).toBe(false);
  });

  it('through a backup and a restore', async () => {
    const h = await settingsHome();
    setReceptionistCharacter(h.home, 'studio', imported(h.home).id);
    const backup = await backupReceptionist(h.home, { slug: 'studio' as never, to: scratch('backup-'), via: 'cli' });
    if (!backup.ok) throw new Error('backup failed');
    expect(existsSync(join(backup.backupDir, 'character', MANNER_FILE))).toBe(true);
    const restored = await restoreReceptionist(h.home, {
      from: backup.backupDir,
      asSlug: 'studio-copy' as never,
      via: 'cli',
      actor: 'operator',
    });
    expect(restored.ok).toBe(true);
    expect(readInstalledCharacter(h.home, 'studio-copy')?.manner).toEqual(MANNER);
  });

  it('to character.show, its words marked as operator text', async () => {
    const h = await settingsHome();
    const { id } = imported(h.home);
    const shown = await h.run(['character', 'show', id as string, '--json']);
    expect(shown.err).toBe('');
    expect(JSON.parse(shown.out).manner).toEqual(MANNER);
    const marked = untrustedPaths(characterShowOperation.output).map(({ path }) => path);
    for (const part of ['traits[]', 'humor', 'treats_people', 'catchphrases[]', 'examples[].said', 'examples[].answer'])
      expect(marked).toContain(`manner.${part}`);
  });
});

describe('manner.json', () => {
  it.each([
    ['not JSON', '{', /not valid JSON/],
    ['too many traits', { traits: Array(MANNER_CAPS.traits + 1).fill('kind') }, /at most 16 traits/],
    ['too long a phrase', { catchphrases: ['x'.repeat(MANNER_CAPS.item + 1)] }, /at most 300 characters/],
    ['a half example', { examples: [{ said: 'Hi' }] }, /./],
  ])('%s is refused on the way in, naming the file', (_what, manner, message) => {
    const result = validateCharacterFolder(mannerFolder(manner));
    if (result.ok) throw new Error('accepted');
    expect(result.errors[0]?.file).toContain(MANNER_FILE);
    expect(result.errors[0]?.message).toMatch(message);
  });

  it('is refused as a link, so nothing outside the folder is read', () => {
    const folder = mannerFolder();
    const outside = join(scratch('outside-'), 'secret.json');
    copyFileSync(join(folder, MANNER_FILE), outside);
    rmSync(join(folder, MANNER_FILE));
    symlinkSync(outside, join(folder, MANNER_FILE));
    expect(validateCharacterFolder(folder).ok).toBe(false);
  });

  it('damaged in the library, it costs the manner and not the character', () => {
    const home = scratch('home-') as HomePath;
    const { id, dir, manifest } = imported(home);
    writeFileSync(join(dir, MANNER_FILE), '{');
    const read = readLibraryCharacter(home, id as string);
    expect(read?.manifest).toEqual(manifest);
    expect(read?.manner).toBeUndefined();
  });

  it('keeps one plain line per part and leaves out what a later release adds', () => {
    const text = JSON.stringify({
      humor: 'Dry.\nVery\u0007 dry.\u202E',
      traits: [' tidy '],
      mood: 'new',
      examples: [],
    });
    expect(parseManner(text)).toEqual({ ok: true, manner: { humor: 'Dry. Very dry.', traits: ['tidy'] } });
    expect(parseManner('{}')).toEqual({ ok: true });
  });

  it('a folder without one is a character as before', () => {
    const home = scratch('home-') as HomePath;
    const folder = join(scratch('plain-'), 'folder');
    cpSync(mannerFolder(), folder, { recursive: true });
    rmSync(join(folder, MANNER_FILE));
    const character = imported(home, folder);
    expect(character).not.toHaveProperty('manner');
    expect(personaOfCharacter(character)).toBe(character.manifest.persona);
  });
});
