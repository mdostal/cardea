// The `character.catalogue` adapter (PANT-3535, D65, D66): a small index of ready characters other people made,
// each with its picture, name, licence, credit and address. Cardea makes no art: an entry either points at the
// maker's own page, or names a picture (and optionally a VRM or GLB model) Cardea downloads from the maker on the
// operator's request and imports in the character format, with the licence and credit kept beside it.
//
// The index holds text and addresses only; nothing an entry names is copied into the repository. An entry with no
// licence, or a licence that does not say whether commercial use, change and redistribution are allowed and
// whether credit is required, fails the schema and is left out. Prices and paid items name who sells them; Cardea
// takes no payment (D8). A referral address is shown only with the PANT-3528 sentence, and `sign_up.referrals off`
// removes it.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import {
  CHARACTER_CAPS,
  CHARACTER_IMAGE_MAX_BYTES,
  CHARACTER_MODEL_MAX_BYTES,
  inspectImageBytes,
  inspectModelBytes,
  validateCharacterFolder,
} from '../../character/format.js';
import type { CharacterAdapter } from '../../contracts/character.js';
import { isPublicHttps, publicGet } from '../../net/public-get.js';
import { stripControl } from '../../screening/config.js';
import { SIGN_UP_DISCLOSURE, type SignUpChoice } from '../sign-up-links.js';

export const CHARACTER_CATALOGUE = 'character.catalogue' as const;
export const CATALOGUE_PICK = 'entry';
/** The largest index file read; a catalogue is a short list, not a store. */
export const CATALOGUE_INDEX_MAX_BYTES = 256 * 1024;
export const CATALOGUE_MAX_ENTRIES = 200;

/** Says why an entry cannot be read or taken, in fixed words, never the server's own. */
export class CatalogueError extends Error {
  override name = 'CatalogueError';
}

function text(max: number) {
  return z
    .string()
    .transform((value) =>
      stripControl(value)
        .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .pipe(z.string().min(1).max(max));
}

const https = z
  .string()
  .max(2048)
  .refine((value) => URL.canParse(value) && isPublicHttps(new URL(value)), 'must be a public https address');

const licenceSchema = z.strictObject({
  /** e.g. `CC0 1.0` or `VRM Public License 1.0`. */
  name: text(80),
  /** The licence or terms page, on the source's own site. */
  url: https,
  /** The day the licence was read on that page (YYYY-MM-DD). */
  read_on: z.iso.date(),
  commercial: z.boolean(),
  modify: z.boolean(),
  redistribute: z.boolean(),
  credit_required: z.boolean(),
});

const modelSchema = z.strictObject({
  format: z.enum(['vrm', 'glb']),
  url: https,
  bytes: z.int().min(1).max(CHARACTER_MODEL_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const entrySchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  name: text(CHARACTER_CAPS.name),
  kind: z.enum(['2d', '3d']),
  /** The character's own page, where the maker shows and offers it. */
  address: https,
  /** A picture of it on the maker's site, shown in the gallery and never copied into the repository. */
  picture: https.optional(),
  licence: licenceSchema,
  /** The credit line the maker asks for, kept with the character once it is taken. */
  credit: text(200),
  /** What Cardea downloads from the maker when the operator takes it; absent means "open the address". */
  download: z.strictObject({ picture: https, model: modelSchema.optional() }).optional(),
  /** Who sells it and for how much, when it is a paid item. Cardea takes no payment. */
  seller: z.strictObject({ name: text(80), price: text(40) }).optional(),
  /** The address through a referral programme Cardea's makers joined (PANT-3528). */
  referral: https.optional(),
});

const indexSchema = z.strictObject({
  format_version: z.literal(1),
  title: text(80),
  entries: z.array(z.unknown()).max(CATALOGUE_MAX_ENTRIES),
});

export type CatalogueEntry = z.infer<typeof entrySchema>;
export type CatalogueLicence = z.infer<typeof licenceSchema>;
export interface CatalogueIndex {
  title: string;
  entries: CatalogueEntry[];
  /** Entries left out, by position, with the first reason. */
  skipped: { index: number; reason: string }[];
}

/**
 * Reads an index file's text. A malformed file is refused whole; a malformed entry, including one whose licence
 * is missing or unclear, is left out and named in `skipped`. Duplicate ids keep the first.
 */
export function parseCatalogueIndex(raw: string): CatalogueIndex {
  let data: unknown;
  try {
    data = parse(raw, { maxAliasCount: 0 });
  } catch {
    throw new CatalogueError('The catalogue index is not valid YAML or JSON.');
  }
  const index = indexSchema.safeParse(data);
  if (!index.success) throw new CatalogueError('The catalogue index does not match the format (format_version 1).');
  const entries: CatalogueEntry[] = [];
  const skipped: CatalogueIndex['skipped'] = [];
  const seen = new Set<string>();
  index.data.entries.forEach((row, i) => {
    const entry = entrySchema.safeParse(row);
    if (!entry.success) {
      const issue = entry.error.issues[0];
      skipped.push({ index: i, reason: `${issue?.path.join('.') || 'entry'}: ${issue?.message ?? 'invalid'}` });
      return;
    }
    if (seen.has(entry.data.id)) {
      skipped.push({ index: i, reason: `id: ${entry.data.id} is listed twice` });
      return;
    }
    seen.add(entry.data.id);
    entries.push(entry.data);
  });
  return { title: index.data.title, entries, skipped };
}

/** The index that ships with Cardea: `src/character/starters/catalogue.yaml`. */
export function bundledCatalogueFile(): string {
  return fileURLToPath(new URL('../../character/starters/catalogue.yaml', import.meta.url));
}

export function readBundledCatalogue(): CatalogueIndex {
  return parseCatalogueIndex(readFileSync(bundledCatalogueFile(), 'utf8'));
}

/** The index the starter gallery and `character.import --catalogue` read: the bundled one (replaceable in tests). */
export const starterCatalogue = {
  read(): CatalogueIndex {
    return readBundledCatalogue();
  },
};

/**
 * The address to show for an entry, and the disclosure beside it when it is a referral. The install's
 * `sign_up.referrals off` (PANT-3528) always shows the plain address.
 */
export function entryAddress(entry: CatalogueEntry, choice: SignUpChoice): { url: string; disclosure?: string } {
  if (choice.referrals && entry.referral !== undefined) return { url: entry.referral, disclosure: SIGN_UP_DISCLOSURE };
  return { url: entry.address };
}

/** One sentence on what the licence allows, shown before an entry is taken. */
export function licenceSummary(licence: CatalogueLicence): string {
  const yes = (allowed: boolean, what: string) => `${what} ${allowed ? 'allowed' : 'not allowed'}`;
  return [
    licence.name,
    yes(licence.commercial, 'commercial use'),
    yes(licence.modify, 'changes'),
    yes(licence.redistribute, 'redistribution'),
    licence.credit_required ? 'credit required' : 'no credit required',
  ].join('; ');
}

export const catalogueTransport = {
  // One public https GET, no redirect followed.
  async get(url: URL, limit: number): Promise<Buffer> {
    const answer = await publicGet(url, {}, limit).catch(() => undefined);
    if (answer?.status !== 200) throw new CatalogueError('The maker’s file could not be downloaded.');
    return answer.body;
  },
};

async function download(raw: string, limit: number): Promise<Buffer> {
  const url = new URL(raw);
  if (!isPublicHttps(url)) throw new CatalogueError('The maker’s file is not at a public https address.');
  return catalogueTransport.get(url, limit);
}

/**
 * Downloads an entry's picture (and model, when it lists one) into a new folder in the character format. The
 * picture must be a PNG, JPEG or WebP image; a model must match the listed size and SHA-256 and pass the glTF
 * header check. An entry with no download is refused: the operator opens its address instead.
 */
export async function prepareCatalogueFolder(entry: CatalogueEntry) {
  if (entry.download === undefined) {
    throw new CatalogueError(`"${entry.id}" is offered on the maker's page only: open ${entry.address}`);
  }
  const folder = mkdtempSync(join(tmpdir(), 'cardea-catalogue-'));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  try {
    const bytes = await download(entry.download.picture, CHARACTER_IMAGE_MAX_BYTES);
    const image = inspectImageBytes(bytes, 'idle');
    if (!image.ok) throw new CatalogueError('The maker’s picture is not a PNG, JPEG or WebP image.');
    const idle = `idle.${image.format}`;
    writeFileSync(join(folder, idle), bytes, { mode: 0o600 });

    const models = [];
    const model = entry.download.model;
    if (model !== undefined) {
      const file = `models/model-1.${model.format}`;
      const data = await download(model.url, CHARACTER_MODEL_MAX_BYTES);
      if (data.length !== model.bytes || createHash('sha256').update(data).digest('hex') !== model.sha256) {
        throw new CatalogueError('The maker’s model does not match the size and SHA-256 the catalogue lists.');
      }
      if (!inspectModelBytes(data, model.format, file).ok) {
        throw new CatalogueError('The maker’s model is not a glTF 2.0 binary.');
      }
      mkdirSync(dirname(join(folder, file)), { recursive: true, mode: 0o700 });
      writeFileSync(join(folder, file), data, { mode: 0o600 });
      models.push({ format: model.format, path: file });
    }

    writeFileSync(
      join(folder, 'character.yaml'),
      stringify({
        format_version: 1,
        name: entry.name,
        states: { idle },
        ...(models.length > 0 ? { models } : {}),
      }),
      { mode: 0o600 },
    );
    const validation = validateCharacterFolder(folder);
    if (!validation.ok) throw new CatalogueError('The downloaded character does not pass the character format.');
    return { folder, source: entry.address, validation, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** Looks an entry up in an index and prepares it; `input.entry` is the entry's id. */
export function createCatalogueAdapter(index: CatalogueIndex): CharacterAdapter {
  return {
    async prepareFolder(input) {
      const entry = index.entries.find((e) => e.id === input[CATALOGUE_PICK]);
      if (entry === undefined) throw new CatalogueError('No such entry in the catalogue.');
      return prepareCatalogueFolder(entry);
    },
  };
}
