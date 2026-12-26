// `character.starters` (PANT-3535, D65-D67): a starter gallery of ready characters for an operator who has none,
// read from more than one adapter: the install's linked Flayr account, a folder of their own, and the starter
// catalogue that ships with Cardea (`character.catalogue`). It reads and changes nothing; taking one is
// `character.import`. Each catalogue entry carries its licence and credit, shown here before it is taken; a paid
// item names who sells it, and Cardea takes no payment. A referral address carries the PANT-3528 sentence and
// `sign_up.referrals off` removes it; whether an entry has one never changes the order.
//
// Not `character.gallery`: that name already belongs to one library character's own pictures (s20).
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  type CatalogueEntry,
  CHARACTER_CATALOGUE,
  entryAddress,
  licenceSummary,
  starterCatalogue,
} from '../../adapters/character/catalogue.js';
import { FLAYR, listFlayr } from '../../adapters/character/flayr.js';
import { CHARACTER_LOCAL_ID } from '../../adapters/character/local.js';
import { DEFAULT_SIGN_UP_CHOICE, type SignUpChoice, signUpChoiceOf } from '../../adapters/sign-up-links.js';
import { flayrLinked } from '../../character/flayr-account.js';
import { validateCharacterFolder } from '../../character/format.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { INSTANCE_DB, openSystemStore } from '../../store/system-store.js';
import type { Operation } from '../types.js';
import { fromFlayr, linkedFlayr } from './character-flayr.js';

/** The most subfolders of an operator's folder read for one gallery. */
export const STARTER_FOLDER_MAX = 50;

/** The sentence beside a paid item: who sells it, and that Cardea takes no payment (D8). */
export function soldBy(seller: { name: string; price: string }): string {
  return `Sold by ${seller.name} (${seller.price}); Cardea takes no payment.`;
}

const licenceOutput = z.strictObject({
  name: z.string(),
  url: z.string(),
  read_on: z.string(),
  commercial: z.boolean(),
  modify: z.boolean(),
  redistribute: z.boolean(),
  credit_required: z.boolean(),
});

const input = z.strictObject({
  /** A folder of the operator's own: itself a character, or holding one character per subfolder. */
  folder: z.string().min(1).max(1024).optional(),
});

const output = z.strictObject({
  entries: z.array(
    z.strictObject({
      adapter: z.string(),
      id: z.string(),
      // Flayr and folder names are outside text (D47).
      name: untrusted(z.string(), { source: 'operator' }),
      kind: z.enum(['2d', '3d']).nullable(),
      /** A picture on the maker's site (catalogue only; a Flayr still comes from `character.flayr.still`). */
      picture: z.string().nullable(),
      /** Where the maker shows it; a referral address only with `disclosure` beside it. */
      address: z.string().nullable(),
      disclosure: z.string().nullable(),
      licence: licenceOutput.nullable(),
      licence_summary: z.string().nullable(),
      /** The credit kept with it once taken. */
      credit: untrusted(z.string(), { source: 'operator' }).nullable(),
      seller: z.strictObject({ name: z.string(), price: z.string() }).nullable(),
      sold_by: z.string().nullable(),
      /** The command that takes it into the library, or null when it is offered on the maker's page only. */
      take: z.string().nullable(),
    }),
  ),
  /** Each adapter read, and why it gave nothing when it did not. */
  sources: z.array(z.strictObject({ adapter: z.string(), available: z.boolean(), note: z.string().nullable() })),
  /** Catalogue entries left out, e.g. for an unclear licence. */
  skipped: z.array(z.strictObject({ index: z.number(), reason: z.string() })),
});

type Entry = z.infer<typeof output>['entries'][number];
type Source = z.infer<typeof output>['sources'][number];

/** The install's sign-up choice; unreadable settings keep referral addresses off. */
async function signUpChoice(home: HomePath): Promise<SignUpChoice> {
  if (!existsSync(join(home, INSTANCE_DB))) return DEFAULT_SIGN_UP_CHOICE;
  try {
    const store = await openSystemStore(home);
    try {
      return signUpChoiceOf(await store.installSettings());
    } finally {
      await store.close();
    }
  } catch {
    return { referrals: false, replaced: {} };
  }
}

/** One catalogue entry as the gallery shows it. */
export function catalogueEntry(entry: CatalogueEntry, choice: SignUpChoice): Entry {
  const address = entryAddress(entry, choice);
  return {
    adapter: CHARACTER_CATALOGUE,
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    picture: entry.picture ?? null,
    address: address.url,
    disclosure: address.disclosure ?? null,
    licence: entry.licence,
    licence_summary: licenceSummary(entry.licence),
    credit: entry.credit,
    seller: entry.seller ?? null,
    sold_by: entry.seller ? soldBy(entry.seller) : null,
    take: entry.download ? `cardea character import --catalogue ${entry.id}` : null,
  };
}

function folderEntry(dir: string): Entry | null {
  const result = validateCharacterFolder(dir);
  if (!result.ok) return null;
  const licence = result.manifest.sheet?.licence;
  return {
    adapter: CHARACTER_LOCAL_ID,
    id: dir,
    name: result.manifest.name,
    kind: result.models.length > 0 ? '3d' : '2d',
    picture: null,
    address: null,
    disclosure: null,
    licence: null,
    licence_summary: null,
    credit: licence?.holder ?? null,
    seller: null,
    sold_by: null,
    take: `cardea character import --folder ${JSON.stringify(dir)}`,
  };
}

/** The folder itself when it is a character, else its subfolders that are (in name order). */
export function readStarterFolder(folder: string): { entries: Entry[]; note: string | null } {
  const root = resolve(folder);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) return { entries: [], note: 'The folder does not exist.' };
  if (existsSync(join(root, 'character.yaml'))) {
    const one = folderEntry(root);
    return one
      ? { entries: [one], note: null }
      : { entries: [], note: 'The folder does not pass `character validate`.' };
  }
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
  const entries = dirs
    .slice(0, STARTER_FOLDER_MAX)
    .map((name) => folderEntry(join(root, name)))
    .filter((e): e is Entry => e !== null);
  const note =
    dirs.length > STARTER_FOLDER_MAX
      ? `Only the first ${STARTER_FOLDER_MAX} subfolders were read.`
      : entries.length === 0
        ? 'No subfolder passes `character validate`.'
        : null;
  return { entries, note };
}

async function flayrEntries(home: HomePath): Promise<{ entries: Entry[]; source: Source }> {
  if (!(await flayrLinked(home))) {
    return {
      entries: [],
      source: { adapter: FLAYR, available: false, note: 'No Flayr account is linked: cardea character flayr link' },
    };
  }
  try {
    const { key, base } = await linkedFlayr(home);
    const characters = await fromFlayr(() => listFlayr(key, base));
    const entries = characters.map(
      (c): Entry => ({
        adapter: FLAYR,
        id: c.id,
        name: c.name,
        kind: null,
        picture: null,
        address: null,
        disclosure: null,
        licence: null,
        licence_summary: null,
        credit: null,
        seller: null,
        sold_by: null,
        take: `cardea character import --flayr ${c.id}`,
      }),
    );
    return { entries, source: { adapter: FLAYR, available: true, note: null } };
  } catch (error) {
    const note = error instanceof Error ? error.message : 'Flayr read failed.';
    return { entries: [], source: { adapter: FLAYR, available: false, note } };
  }
}

export const characterStartersOperation: Operation<typeof input, typeof output> = {
  name: 'character.starters',
  description:
    "List ready characters to start from: the linked Flayr account's, those in a folder of your own (--folder), and Cardea's starter catalogue of characters other people made, each with its licence, credit, address and, for a paid item, who sells it (Cardea takes no payment). Reads only; take one with `character.import`.",
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { folder }) {
    const entries: Entry[] = [];
    const sources: Source[] = [];

    const flayr = await flayrEntries(ctx.home);
    entries.push(...flayr.entries);
    sources.push(flayr.source);

    if (folder !== undefined) {
      const local = readStarterFolder(folder);
      entries.push(...local.entries);
      sources.push({ adapter: CHARACTER_LOCAL_ID, available: local.entries.length > 0, note: local.note });
    }

    const catalogue = starterCatalogue.read();
    const choice = await signUpChoice(ctx.home);
    // The index's own order: a referral address never moves an entry up.
    entries.push(...catalogue.entries.map((entry) => catalogueEntry(entry, choice)));
    sources.push({
      adapter: CHARACTER_CATALOGUE,
      available: catalogue.entries.length > 0,
      note: catalogue.entries.length > 0 ? null : 'The starter catalogue lists no entry.',
    });

    return { entries, sources, skipped: catalogue.skipped };
  },
};
