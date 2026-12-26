// PANT-3535: the starter catalogue's index file. An entry whose licence is missing or unclear is left out; a
// referral address shows only with the PANT-3528 sentence and `sign_up.referrals off` removes it; a referral
// never changes the order; a paid item names who sells it; nothing is fetched but the maker's own files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CatalogueError,
  catalogueTransport,
  entryAddress,
  licenceSummary,
  parseCatalogueIndex,
  prepareCatalogueFolder,
  readBundledCatalogue,
} from '../../src/adapters/character/catalogue.js';
import { SIGN_UP_DISCLOSURE } from '../../src/adapters/sign-up-links.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { catalogueEntry, soldBy } from '../../src/operations/ops/character-starters.js';

afterEach(() => vi.restoreAllMocks());

const ON = { referrals: true, replaced: {} };
const OFF = { referrals: false, replaced: {} };

const licence = {
  name: 'CC0 1.0',
  url: 'https://maker.example.com/licence',
  read_on: '2026-12-25',
  commercial: true,
  modify: true,
  redistribute: true,
  credit_required: false,
};

function entry(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Character ${id}`,
    kind: '2d',
    address: `https://maker.example.com/${id}`,
    licence,
    credit: `${id} by Example Maker`,
    ...extra,
  };
}

function index(entries: unknown[]): string {
  return stringify({ format_version: 1, title: 'Test catalogue', entries }, { aliasDuplicateObjects: false });
}

/** The first PNG of the bundled default character, as a maker's picture. */
function png(): Buffer {
  const yaml = readFileSync(join(defaultCharacterDir(), 'character.yaml'), 'utf8');
  const idle = /^\s+idle: (\S+)$/m.exec(yaml)?.[1] ?? '';
  return readFileSync(join(defaultCharacterDir(), idle));
}

describe('character.catalogue index', () => {
  it('leaves out an entry whose licence is missing or unclear, and a second entry with the same id', () => {
    const { credit_required: _, ...unclear } = licence;
    const parsed = parseCatalogueIndex(
      index([
        entry('one'),
        entry('no-licence', { licence: undefined }),
        entry('unclear', { licence: unclear }),
        entry('not-read', { licence: { ...licence, read_on: 'last year' } }),
        entry('one'),
        entry('plain-http', { address: 'http://maker.example.com/x' }),
      ]),
    );
    expect(parsed.entries.map((e) => e.id)).toEqual(['one']);
    expect(parsed.skipped.map((s) => s.index)).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.skipped[1]?.reason).toMatch(/^licence\.credit_required/);
    expect(parsed.skipped[3]?.reason).toBe('id: one is listed twice');
  });

  it('refuses a file that is not an index, and strips control and direction characters from its text', () => {
    expect(() => parseCatalogueIndex('entries: [')).toThrow(CatalogueError);
    expect(() => parseCatalogueIndex(stringify({ format_version: 2, title: 'x', entries: [] }))).toThrow(
      /format_version 1/,
    );
    const parsed = parseCatalogueIndex(index([entry('one', { name: 'Ada‮\u0007  Lovelace' })]));
    expect(parsed.entries[0]?.name).toBe('Ada Lovelace');
  });

  it('ships a bundled index in which every entry reads, with its licence read on a stated day', () => {
    const bundled = readBundledCatalogue();
    expect(bundled.skipped).toEqual([]);
    expect(bundled.entries.length).toBeGreaterThan(0);
    for (const one of bundled.entries) {
      expect(one.licence.read_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // None of the starter sources has a referral programme (docs/research/starter-gallery.md).
      expect(one.referral).toBeUndefined();
    }
  });

  it('shows a referral address only with the disclosure, removes it when referrals are off, and keeps the order', () => {
    const parsed = parseCatalogueIndex(
      index([
        entry('plain'),
        entry('referred', { referral: 'https://maker.example.com/r/cardea' }),
        entry('last'),
      ]),
    );
    const referred = parsed.entries[1];
    if (!referred) throw new Error('missing entry');
    expect(entryAddress(referred, ON)).toEqual({
      url: 'https://maker.example.com/r/cardea',
      disclosure: SIGN_UP_DISCLOSURE,
    });
    expect(entryAddress(referred, OFF)).toEqual({ url: 'https://maker.example.com/referred' });

    const on = parsed.entries.map((e) => catalogueEntry(e, ON));
    const off = parsed.entries.map((e) => catalogueEntry(e, OFF));
    expect(on.map((e) => e.id)).toEqual(['plain', 'referred', 'last']);
    expect(off.map((e) => e.id)).toEqual(on.map((e) => e.id));
    expect(on[1]?.disclosure).toBe(SIGN_UP_DISCLOSURE);
    expect(off.every((e) => e.disclosure === null && !e.address?.includes('/r/'))).toBe(true);
  });

  it('names who sells a paid item and says Cardea takes no payment', () => {
    const [paid] = parseCatalogueIndex(
      index([entry('paid', { seller: { name: 'Example Shop', price: '5 EUR' } })]),
    ).entries;
    if (!paid) throw new Error('missing entry');
    const shown = catalogueEntry(paid, ON);
    expect(shown.sold_by).toBe('Sold by Example Shop (5 EUR); Cardea takes no payment.');
    expect(shown.sold_by).toBe(soldBy({ name: 'Example Shop', price: '5 EUR' }));
    expect(shown.take).toBeNull();
    expect(shown.licence_summary).toBe(licenceSummary(licence));
    expect(shown.licence_summary).toBe(
      'CC0 1.0; commercial use allowed; changes allowed; redistribution allowed; no credit required',
    );
  });
});

describe('character.catalogue download', () => {
  it('refuses an entry offered on the maker page only, without fetching anything', async () => {
    const get = vi.spyOn(catalogueTransport, 'get');
    const [only] = parseCatalogueIndex(index([entry('page-only')])).entries;
    if (!only) throw new Error('missing entry');
    await expect(prepareCatalogueFolder(only)).rejects.toThrow(/offered on the maker's page only/);
    expect(get).not.toHaveBeenCalled();
  });

  it("downloads the maker's picture into a character folder named after the entry", async () => {
    const get = vi.spyOn(catalogueTransport, 'get').mockResolvedValue(png());
    const [one] = parseCatalogueIndex(
      index([entry('one', { download: { picture: 'https://maker.example.com/one.png' } })]),
    ).entries;
    if (!one) throw new Error('missing entry');
    const prepared = await prepareCatalogueFolder(one);
    try {
      expect(get).toHaveBeenCalledTimes(1);
      expect(String(get.mock.calls[0]?.[0])).toBe('https://maker.example.com/one.png');
      expect(prepared.source).toBe('https://maker.example.com/one');
      expect(prepared.validation.ok && prepared.validation.manifest.name).toBe('Character one');
    } finally {
      prepared.cleanup();
    }
  });

  it('refuses a picture that is not an image and a model whose size or SHA-256 differs', async () => {
    vi.spyOn(catalogueTransport, 'get').mockResolvedValue(Buffer.from('<html>not a picture</html>'));
    const [bad] = parseCatalogueIndex(
      index([entry('bad', { download: { picture: 'https://maker.example.com/bad.png' } })]),
    ).entries;
    if (!bad) throw new Error('missing entry');
    await expect(prepareCatalogueFolder(bad)).rejects.toThrow(/not a PNG, JPEG or WebP/);

    const picture = png();
    vi.spyOn(catalogueTransport, 'get').mockImplementation(async (url) =>
      String(url).endsWith('.vrm') ? Buffer.from('glTF-but-not-the-listed-file') : picture,
    );
    const [model] = parseCatalogueIndex(
      index([
        entry('model', {
          kind: '3d',
          download: {
            picture: 'https://maker.example.com/model.png',
            model: { format: 'vrm', url: 'https://maker.example.com/m.vrm', bytes: 10, sha256: 'a'.repeat(64) },
          },
        }),
      ]),
    ).entries;
    if (!model) throw new Error('missing entry');
    await expect(prepareCatalogueFolder(model)).rejects.toThrow(/size and SHA-256/);
  });
});
