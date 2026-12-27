// PANT-3535: the starter gallery. `character starters` lists ready characters from more than one adapter (the
// linked Flayr account, a folder of one's own, the starter catalogue), each catalogue entry with its licence and
// credit; `character import --catalogue <id>` shows them before it takes the character, and the credit is kept
// with it in the library, also when an identical character was already there.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHARACTER_CATALOGUE,
  catalogueTransport,
  parseCatalogueIndex,
  prepareCatalogueFolder,
  starterCatalogue,
} from '../../src/adapters/character/catalogue.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { libraryDirOf, readLibraryCharacter } from '../../src/character/library.js';
import { settingsHome } from '../settings/helpers.js';
import { testHomeRoot } from '../support/test-home.js';

afterEach(() => vi.restoreAllMocks());

const SEED_CREDIT = 'Seed-san model by VirtualCast, Inc. (VRM Public License 1.0, https://vrm.dev/en/licenses/1.0/)';

function defaultIdle(): Buffer {
  const yaml = readFileSync(join(defaultCharacterDir(), 'character.yaml'), 'utf8');
  return readFileSync(join(defaultCharacterDir(), /^\s+idle: (\S+)$/m.exec(yaml)?.[1] ?? ''));
}

/** A folder holding two characters of the operator's own, one with a licence holder, and one broken one. */
function ownFolder(): string {
  const root = mkdtempSync(join(testHomeRoot(), 'starters-'));
  for (const name of ['ada', 'bea']) {
    const dir = join(root, name);
    cpSync(defaultCharacterDir(), dir, { recursive: true });
    const yaml = join(dir, 'character.yaml');
    writeFileSync(yaml, readFileSync(yaml, 'utf8').replace(/^name: .*$/m, `name: ${name.toUpperCase()}`));
  }
  cpSync(defaultCharacterDir(), join(root, 'broken'), { recursive: true });
  writeFileSync(join(root, 'broken', 'character.yaml'), 'format_version: 9\n');
  return root;
}

async function install() {
  const h = await settingsHome();
  const prompts: string[] = [];
  const person = {
    confirm: async (text: string) => {
      prompts.push(text);
      return true;
    },
  };
  const run = (...argv: string[]) => h.run(argv, person);
  const json = async (...argv: string[]) => {
    const r = await run(...argv, '--json');
    expect(r.err, argv.join(' ')).toBe('');
    return JSON.parse(r.out);
  };
  return { h, run, json, prompts };
}

describe('PANT-3535 starter gallery', () => {
  it('lists the catalogue with licences and credits, the operator folder, and says Flayr is not linked', async () => {
    const { json } = await install();
    const listed = await json('character', 'starters', '--folder', ownFolder());
    const sources = Object.fromEntries(listed.sources.map((s: { adapter: string }) => [s.adapter, s]));
    expect(sources['character.flayr']).toMatchObject({ available: false, note: expect.stringMatching(/flayr link/) });
    expect(sources['character.local']).toMatchObject({ available: true });
    expect(sources[CHARACTER_CATALOGUE]).toMatchObject({ available: true, note: null });
    expect(listed.skipped).toEqual([]);

    const local = listed.entries.filter((e: { adapter: string }) => e.adapter === 'character.local');
    expect(local.map((e: { name: string }) => e.name)).toEqual(['ADA', 'BEA']);
    expect(local[0].take).toMatch(/^cardea character import --folder "/);

    const seed = listed.entries.find((e: { id: string }) => e.id === 'seed-san');
    expect(seed).toMatchObject({
      adapter: CHARACTER_CATALOGUE,
      kind: '3d',
      credit: SEED_CREDIT,
      licence: { name: 'VRM Public License 1.0', read_on: '2026-12-25', credit_required: true },
      disclosure: null,
      sold_by: null,
      take: 'cardea character import --catalogue seed-san',
    });
    expect(seed.licence_summary).toMatch(/^VRM Public License 1\.0; commercial use allowed/);
    // A page-only entry has no take command: the operator opens the maker's address.
    expect(listed.entries.find((e: { id: string }) => e.id === 'open-peeps')).toMatchObject({ take: null });
  });

  it('shows the licence and credit before taking a catalogue character, and keeps the credit with it', async () => {
    const { h, json, prompts } = await install();
    // The maker's files, as Seed-san's index entry lists them: a picture and a model of the listed size and hash.
    const entry = (await json('character', 'starters')).entries.find((e: { id: string }) => e.id === 'seed-san');
    expect(entry).toBeDefined();
    const get = vi.spyOn(catalogueTransport, 'get').mockImplementation(async (url) => {
      if (String(url).endsWith('.png')) return defaultIdle();
      throw new Error('no model in this test');
    });
    // The model cannot be fetched here, so the import fails plainly and nothing lands in the library.
    const failed = await h.run(['character', 'import', '--catalogue', 'seed-san', '--json'], {
      confirm: async (text: string) => {
        prompts.push(text);
        return true;
      },
    });
    expect(failed.code).not.toBe(0);
    expect(prompts[0]).toContain('Licence: VRM Public License 1.0; commercial use allowed');
    expect(prompts[0]).toContain(`Credit, kept with it: ${SEED_CREDIT}`);
    expect(get).toHaveBeenCalled();
    expect((await json('character', 'list')).characters.map((c: { adapter: string }) => c.adapter)).not.toContain(
      CHARACTER_CATALOGUE,
    );
  });

  it('takes a picture-only entry into the library with its credit and licence, also onto an existing copy', async () => {
    const { h, json, prompts } = await install();
    const picture = defaultIdle();
    vi.spyOn(catalogueTransport, 'get').mockResolvedValue(picture);
    const index = parseCatalogueIndex(
      [
        'format_version: 1',
        'title: Test',
        'entries:',
        '  - id: still-one',
        '    name: Still One',
        '    kind: 2d',
        '    address: https://maker.example.com/still-one',
        '    licence: {name: CC BY 4.0, url: "https://maker.example.com/licence", read_on: 2026-12-25,',
        '      commercial: true, modify: true, redistribute: true, credit_required: true}',
        '    credit: Still One by Example Maker (CC BY 4.0)',
        '    download: {picture: "https://maker.example.com/still-one.png"}',
      ].join('\n'),
    );
    expect(index.skipped).toEqual([]);
    vi.spyOn(starterCatalogue, 'read').mockReturnValue(index);

    const imported = await json('character', 'import', '--catalogue', 'still-one');
    expect(prompts.at(-1)).toBe(
      'Bring in "Still One" from https://maker.example.com/still-one into the character library. Licence: CC BY 4.0; commercial use allowed; changes allowed; redistribution allowed; credit required (https://maker.example.com/licence). Credit, kept with it: Still One by Example Maker (CC BY 4.0).',
    );
    expect(imported).toMatchObject({
      receptionist: null,
      adapter: CHARACTER_CATALOGUE,
      source: 'https://maker.example.com/still-one',
      credit: 'Still One by Example Maker (CC BY 4.0)',
    });
    const kept = JSON.parse(readFileSync(join(libraryDirOf(h.home, imported.id), 'source.json'), 'utf8'));
    expect(kept).toMatchObject({
      adapter: CHARACTER_CATALOGUE,
      credit: 'Still One by Example Maker (CC BY 4.0)',
      licence: { name: 'CC BY 4.0', url: 'https://maker.example.com/licence' },
    });
    expect(readLibraryCharacter(h.home, imported.id)?.source.credit).toBe('Still One by Example Maker (CC BY 4.0)');

    // The same picture taken again reuses the library copy, which keeps its credit.
    const again = await json('character', 'import', '--catalogue', 'still-one');
    expect(again.id).toBe(imported.id);
    expect(again.credit).toBe('Still One by Example Maker (CC BY 4.0)');
  });

  it('adds the credit to an identical character already in the library without one', async () => {
    const { h, json } = await install();
    vi.spyOn(catalogueTransport, 'get').mockResolvedValue(defaultIdle());
    const index = parseCatalogueIndex(
      [
        'format_version: 1',
        'title: Test',
        'entries:',
        '  - id: still-two',
        '    name: Still Two',
        '    kind: 2d',
        '    address: https://maker.example.com/still-two',
        '    licence: {name: CC0 1.0, url: "https://maker.example.com/licence", read_on: 2026-12-25,',
        '      commercial: true, modify: true, redistribute: true, credit_required: false}',
        '    credit: Still Two by Example Maker (CC0)',
        '    download: {picture: "https://maker.example.com/still-two.png"}',
      ].join('\n'),
    );
    vi.spyOn(starterCatalogue, 'read').mockReturnValue(index);
    const entry = index.entries[0];
    if (!entry) throw new Error('missing entry');

    // The same folder the catalogue import builds, first taken from a folder, with no credit.
    const prepared = await prepareCatalogueFolder(entry);
    const copy = join(mkdtempSync(join(testHomeRoot(), 'starters-copy-')), 'still-two');
    cpSync(prepared.folder, copy, { recursive: true });
    prepared.cleanup();
    const local = await json('character', 'import', '--folder', copy);
    expect(readLibraryCharacter(h.home, local.id)?.source).toMatchObject({ adapter: 'character.local' });
    expect(readLibraryCharacter(h.home, local.id)?.source.credit).toBeUndefined();

    const taken = await json('character', 'import', '--catalogue', 'still-two');
    expect(taken.id).toBe(local.id);
    expect(readLibraryCharacter(h.home, local.id)?.source).toMatchObject({
      adapter: 'character.local',
      credit: 'Still Two by Example Maker (CC0)',
      licence: { name: 'CC0 1.0', url: 'https://maker.example.com/licence' },
    });
  });

  it('refuses a page-only entry and an unknown one, naming where to look', async () => {
    const { run } = await install();
    const pageOnly = await run('character', 'import', '--catalogue', 'open-peeps');
    expect(pageOnly.code).not.toBe(0);
    expect(pageOnly.err).toMatch(/offered on the maker's page only: open https:\/\/www\.openpeeps\.com\//);
    const unknown = await run('character', 'import', '--catalogue', 'nobody');
    expect(unknown.err).toMatch(/No starter catalogue entry nobody\. See: cardea character starters/);
    const both = await run('character', 'import', '--catalogue', 'seed-san', '--default');
    expect(both.err).toMatch(/Specify one of --default, --folder, --flayr or --catalogue/);
  });
});
