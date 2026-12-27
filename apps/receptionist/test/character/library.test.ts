// PANT-3378 (s20-character-library): one library of characters per install. Imports land under generated
// ids, identical ones are kept once, and S20.54: removing a character an assistant wears is refused, naming
// the assistants; the default character cannot be removed.
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeAssistant } from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import {
  CHARACTER_ID_PATTERN,
  importIntoLibrary,
  libraryDirOf,
  listLibrary,
  receptionistCharacterId,
} from '../../src/character/library.js';
import { settingsHome } from '../settings/helpers.js';
import { testHomeRoot } from '../support/test-home.js';

const person = { confirm: async () => true };

/** A character folder as `character.local` imports it; its name comes from the operator's file. */
function folderNamed(name: string): string {
  const dir = join(mkdtempSync(join(testHomeRoot(), 'character-')), 'folder');
  cpSync(defaultCharacterDir(), dir, { recursive: true });
  const yaml = join(dir, 'character.yaml');
  writeFileSync(yaml, readFileSync(yaml, 'utf8').replace(/^name: .*$/m, `name: ${name}`));
  return dir;
}

async function install() {
  const h = await settingsHome();
  await h.add('desk');
  const run = (...argv: string[]) => h.run(argv, person);
  const json = async (...argv: string[]) => {
    const r = await run(...argv, '--json');
    expect(r.err, argv.join(' ')).toBe('');
    return JSON.parse(r.out) as Record<string, unknown>;
  };
  return { h, run, json };
}

describe('the character library (PANT-3378)', () => {
  it('imports under a generated id, never one from the imported text, and keeps identical ones once', async () => {
    const { h, json } = await install();
    // A name that looks like an id, or a path, is only a name.
    const folder = folderNamed('chr_0123456789abcdef');
    const first = await json('character', 'import', '--folder', folder);
    expect(first.receptionist).toBeNull();
    expect(first.id).toMatch(CHARACTER_ID_PATTERN);
    expect(first.id).not.toBe('chr_0123456789abcdef');
    expect(existsSync(join(libraryDirOf(h.home, first.id as string), 'character.yaml'))).toBe(true);

    const again = await json('character', 'import', 'desk', '--folder', folder);
    expect(again).toMatchObject({ receptionist: 'desk', id: first.id });
    expect(listLibrary(h.home)).toEqual([first.id]);
    expect(receptionistCharacterId(h.home, 'desk')).toBe(first.id);

    const bundled = await json('character', 'import', 'studio', '--default');
    expect(bundled.id).toBe('default');
    const listed = await json('character', 'list');
    expect(listed.characters).toEqual([
      expect.objectContaining({ id: first.id, name: 'chr_0123456789abcdef', worn_by: ['desk'] }),
      expect.objectContaining({ id: 'default', name: 'Doorway', adapter: 'default', worn_by: ['studio'] }),
    ]);
  });

  it('S20.54: refuses to remove a character an assistant wears, naming the assistants', async () => {
    const { h, run, json } = await install();
    const { id } = await json('character', 'import', 'desk', '--folder', folderNamed('Juniper'));
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: id as string });

    const refused = await run('character', 'remove', id as string);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`Character ${id} is worn by ada, desk`);
    expect(existsSync(libraryDirOf(h.home, id as string))).toBe(true);

    // Taking it off desk's own assistant keeps it in the library; Ada still wears it.
    expect(await json('character', 'remove', '--slug', 'desk')).toMatchObject({
      receptionist: 'desk',
      character: id,
      removed: true,
    });
    expect(receptionistCharacterId(h.home, 'desk')).toBeNull();
    expect(listLibrary(h.home)).toContain(id);
    expect((await run('character', 'remove', id as string)).err).toContain(`Character ${id} is worn by ada;`);

    // Worn by nobody, it goes.
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    expect(await json('character', 'remove', id as string)).toMatchObject({
      receptionist: null,
      character: id,
      removed: true,
    });
    expect(listLibrary(h.home)).not.toContain(id);
  });

  it('S20.54: never removes the default character, even when nobody wears it', async () => {
    const { h, run } = await install();
    const imported = importIntoLibrary(h.home, defaultCharacterDir(), { adapter: 'default', source: 'default' });
    expect(imported.ok && imported.character.id).toBe('default');
    const refused = await run('character', 'remove', 'default');
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('The default character cannot be removed.');
    expect(listLibrary(h.home)).toEqual(['default']);
  });
});
