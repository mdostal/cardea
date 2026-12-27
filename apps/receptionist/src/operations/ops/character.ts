// Character operations (s9-character-format, s20-character-library, D27, D41, D65):
// character.list, character.show, character.validate, character.import (confirmed into the library from Flayr or
// the default, else approval_required),
// character.remove (approval_required). Characters live in the install's library and are named by id; the
// slug form (`--slug <receptionist>`) names the character that receptionist's own assistant wears, for one
// release (PANT-3378).
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  CATALOGUE_PICK,
  CatalogueError,
  CHARACTER_CATALOGUE,
  createCatalogueAdapter,
  licenceSummary,
  starterCatalogue,
} from '../../adapters/character/catalogue.js';
import { createFlayrAdapter, FLAYR, FLAYR_PICK } from '../../adapters/character/flayr.js';
import { CHARACTER_LOCAL_ID } from '../../adapters/character/local.js';
import { defaultCharacterDir } from '../../character/default.js';
import { CHARACTER_STATES, MOUTH_SHAPES, validateCharacterFolder } from '../../character/format.js';
import {
  DEFAULT_CHARACTER_ID,
  deleteFromLibrary,
  importIntoLibrary,
  listLibrary,
  readLibraryCharacter,
} from '../../character/library.js';
import { importCharacterFromFolder, removeInstalledCharacter } from '../../character/store.js';
import { untrusted } from '../../control/untrusted.js';
import { characterGalleryOperation, characterPlaceOperation } from './character-images.js';
import { characterFlayrChangesOperation, characterRefreshOperation } from './character-refresh.js';
import { characterSampleOperation, characterVoicesOperation } from './character-voice.js';

export { characterFlayrChangesOperation, characterRefreshOperation };

import { OperationError, RefusedOperationError } from '../registry.js';
import type { ApprovalCheck, Operation } from '../types.js';
import { fromFlayr, linkedFlayr } from './character-flayr.js';
import { characterRef, characterRefFields, wearersOf } from './character-ref.js';
import { characterStartersOperation } from './character-starters.js';
import { slugField } from './fields.js';
import { byName, faceNames } from './plain-words.js';

const listInput = z.strictObject({});
const listOutput = z.strictObject({
  characters: z.array(
    z.strictObject({
      id: z.string(),
      name: untrusted(z.string(), { source: 'operator' }),
      adapter: z.string(),
      source: untrusted(z.string(), { source: 'operator' }),
      /** The maker's credit kept with it (PANT-3535); null when it came with none. */
      credit: untrusted(z.string(), { source: 'operator' }).nullable(),
      /** The assistants wearing it: stored ones, and receptionists' own by their slug. */
      worn_by: z.array(z.string()),
    }),
  ),
});

/** Lists the characters in the install's library and who wears each. */
export const characterListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'character.list',
  description:
    "List the characters in this install's library: each id, name, adapter, source and kept credit, and the assistants that wear it.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const characters = [];
    for (const id of listLibrary(ctx.home)) {
      const character = readLibraryCharacter(ctx.home, id);
      if (character === null) continue;
      characters.push({
        id,
        name: character.manifest.name,
        adapter: character.source.adapter,
        source: character.source.source,
        credit: character.source.credit ?? null,
        worn_by: await wearersOf(ctx.home, id),
      });
    }
    return { characters };
  },
};

const showInput = z.strictObject(characterRefFields);
const showOutput = z.strictObject({
  /** The receptionist named by `--slug`; null when the character was named by its id. */
  receptionist: z.string().nullable(),
  /** Its library id; null when none is installed, or it is still in the old per-receptionist layout. */
  id: z.string().nullable(),
  installed: z.boolean(),
  name: untrusted(z.string(), { source: 'operator' }).nullable(),
  adapter: z.string().nullable(),
  source: untrusted(z.string(), { source: 'operator' }).nullable(),
  /** When it was imported or last refreshed (ISO 8601); null when not installed or not recorded. */
  imported_at: z.string().nullable(),
  /** The maker's credit kept with a character taken from the starter catalogue (PANT-3535). */
  credit: untrusted(z.string(), { source: 'operator' }).nullable(),
  /** The licence it was taken under, as the catalogue listed it. */
  taken_under: z.strictObject({ name: z.string(), url: z.string() }).nullable(),
  states: z.array(z.string()),
  fallbacks: z.array(z.string()),
  defaultBackground: z.string().nullable(),
  sheet: z
    .strictObject({
      age: z.literal('adult'),
      ai_labeled: z.literal(true),
      look: untrusted(z.string(), { source: 'operator' }).nullable(),
      tagline: untrusted(z.string(), { source: 'operator' }).nullable(),
      pronouns: untrusted(z.string(), { source: 'operator' }).nullable(),
      licence: z
        .strictObject({ holder: untrusted(z.string(), { source: 'operator' }), live_agent_use: z.boolean() })
        .nullable(),
      likeness: z
        .strictObject({
          real_person: z.boolean(),
          consent_ref: untrusted(z.string(), { source: 'operator' }).nullable(),
        })
        .nullable(),
    })
    .nullable(),
  wiki: z.array(z.strictObject({ slug: z.string(), title: untrusted(z.string(), { source: 'operator' }) })),
  hasLayers: z.boolean(),
  mouthShapes: z.array(z.string()),
  models: z.array(z.strictObject({ format: z.string(), bytes: z.number() })),
  /** The parts of its manner (PANT-3656); null when it has none. */
  manner: z
    .strictObject({
      traits: z.array(untrusted(z.string(), { source: 'operator' })),
      humor: untrusted(z.string(), { source: 'operator' }).nullable(),
      treats_people: untrusted(z.string(), { source: 'operator' }).nullable(),
      catchphrases: z.array(untrusted(z.string(), { source: 'operator' })),
      examples: z.array(
        z.strictObject({
          said: untrusted(z.string(), { source: 'operator' }),
          answer: untrusted(z.string(), { source: 'operator' }),
        }),
      ),
    })
    .nullable(),
});

/** Shows one library character, or the one a receptionist's own assistant wears. */
export const characterShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'character.show',
  description:
    "Show a character from the library by its id, or by --slug <receptionist> the one that receptionist's own assistant wears: its source, states, fallbacks, manner and open-character profile.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { id, slug }) {
    const ref = characterRef(ctx.home, { id, slug });
    const installed = ref.character;
    if (!installed) {
      return {
        receptionist: ref.receptionist,
        id: null,
        installed: false,
        name: null,
        adapter: null,
        source: null,
        imported_at: null,
        credit: null,
        taken_under: null,
        states: [],
        fallbacks: [],
        defaultBackground: null,
        sheet: null,
        wiki: [],
        hasLayers: false,
        mouthShapes: [],
        models: [],
        manner: null,
      };
    }
    const providedStates = CHARACTER_STATES.filter((s) => installed.manifest.states[s] !== undefined);
    const sheet = installed.manifest.sheet
      ? {
          age: installed.manifest.sheet.age,
          ai_labeled: installed.manifest.sheet.ai_labeled,
          look: installed.manifest.sheet.look ?? null,
          tagline: installed.manifest.sheet.tagline ?? null,
          pronouns: installed.manifest.sheet.pronouns ?? null,
          licence: installed.manifest.sheet.licence ?? null,
          likeness: installed.manifest.sheet.likeness
            ? {
                real_person: installed.manifest.sheet.likeness.real_person,
                consent_ref: installed.manifest.sheet.likeness.consent_ref ?? null,
              }
            : null,
        }
      : null;
    const mouthShapes = installed.manifest.layers?.mouth
      ? MOUTH_SHAPES.filter((shape) => installed.manifest.layers?.mouth?.[shape] !== undefined)
      : [];
    return {
      receptionist: ref.receptionist,
      id: ref.id,
      installed: true,
      name: installed.manifest.name,
      adapter: installed.source.adapter,
      source: installed.source.source,
      imported_at: installed.source.imported_at || null,
      credit: installed.source.credit ?? null,
      taken_under: installed.source.licence ?? null,
      states: [...providedStates],
      fallbacks: [...installed.fallbacks],
      defaultBackground: installed.defaultBackground,
      sheet,
      wiki: installed.wiki.map((p) => ({ slug: p.slug, title: p.title })),
      hasLayers: Boolean(installed.manifest.layers),
      mouthShapes: [...mouthShapes],
      models: installed.models.map((m) => ({ format: m.format, bytes: m.bytes })),
      manner: installed.manner
        ? {
            traits: [...(installed.manner.traits ?? [])],
            humor: installed.manner.humor ?? null,
            treats_people: installed.manner.treats_people ?? null,
            catchphrases: [...(installed.manner.catchphrases ?? [])],
            examples: (installed.manner.examples ?? []).map(({ said, answer }) => ({ said, answer })),
          }
        : null,
    };
  },
};

const validateInput = z.strictObject({ folder: z.string().min(1).max(1024) });
const validateOutput = z.strictObject({
  ok: z.boolean(),
  name: untrusted(z.string(), { source: 'operator' }).nullable(),
  states: z.array(z.string()),
  fallbacks: z.array(z.string()),
  defaultBackground: z.string().nullable(),
  images: z.number(),
  wiki: z.number(),
  layers: z.boolean(),
  models: z.number(),
  errors: z.array(z.strictObject({ file: z.string(), message: z.string() })),
});

/** Validates a character folder against the Cardea character format. */
export const characterValidateOperation: Operation<typeof validateInput, typeof validateOutput> = {
  name: 'character.validate',
  description:
    'Validate a character folder (character.yaml, its images and manner.json) and list states that fall back to idle.',
  input: validateInput,
  output: validateOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(_ctx, { folder }) {
    const result = validateCharacterFolder(resolve(folder));
    if (!result.ok) {
      return {
        ok: false,
        name: null,
        states: [],
        fallbacks: [],
        defaultBackground: null,
        images: 0,
        wiki: 0,
        layers: false,
        models: 0,
        errors: result.errors,
      };
    }
    const providedStates = CHARACTER_STATES.filter((s) => result.manifest.states[s] !== undefined);
    return {
      ok: true,
      name: result.manifest.name,
      states: [...providedStates],
      fallbacks: [...result.fallbacks],
      defaultBackground: result.defaultBackground,
      images: result.images.length,
      wiki: result.wiki.length,
      layers: Boolean(result.manifest.layers),
      models: result.models.length,
      errors: [],
    };
  },
};

const importInput = z.strictObject({
  /** The receptionist whose own assistant wears it after the import; absent, it only goes into the library. */
  slug: slugField.optional(),
  folder: z.string().min(1).max(1024).optional(),
  default: z.boolean().optional(),
  adapter: z.string().min(1).max(64).optional(),
  /** A character of the install's linked Flayr account, by its Flayr id (`character.flayr.list`). */
  flayr: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
    .optional(),
  /** An entry of the starter catalogue, by its id (`character.starters`). */
  catalogue: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .optional(),
});

/** The starter catalogue entry `id`, or a refusal naming `character.starters`. */
function catalogueEntryOf(id: string) {
  const entry = starterCatalogue.read().entries.find((e) => e.id === id);
  if (entry === undefined) {
    throw new RefusedOperationError(`No starter catalogue entry ${id}. See: cardea character starters`);
  }
  return entry;
}

/** Where an imported face goes, with the receptionist in `slug` as it is called in the sentence. */
const intoText = (slug: string | undefined): string =>
  slug === undefined ? ' into the face library' : ` and let ${slug} wear it`;

/** What the confirmation shows before a catalogue face is taken: its licence and the credit kept with it. */
function describeCatalogue(id: string, into: string): string {
  const entry = starterCatalogue.read().entries.find((e) => e.id === id);
  if (entry === undefined) return `Bring in the starter face ${id}${into}.`;
  return `Bring in "${entry.name}" from ${entry.address}${into}. Licence: ${licenceSummary(entry.licence)} (${entry.licence.url}). Credit, kept with it: ${entry.credit}.`;
}

const importOutput = z.strictObject({
  receptionist: z.string().nullable(),
  /** Its library id: a new one, or that of an identical character already there. */
  id: z.string(),
  // A Flayr character's name and source are outside text (D47).
  name: untrusted(z.string(), { source: 'operator' }),
  adapter: z.string(),
  source: untrusted(z.string(), { source: 'operator' }),
  /** The maker's credit line kept with it, for a character from the starter catalogue. */
  credit: untrusted(z.string(), { source: 'operator' }).nullable(),
  fallbacks: z.array(z.string()),
  next: z.string(),
});

const importText = ({ slug, folder, default: useDefault, flayr, catalogue }: z.infer<typeof importInput>): string =>
  useDefault
    ? `Bring Cardea's plain face${intoText(slug)}.`
    : flayr !== undefined
      ? `Bring the face ${flayr} from Flayr${intoText(slug)}.`
      : catalogue !== undefined
        ? describeCatalogue(catalogue, intoText(slug))
        : `Bring in the face from the folder ${folder ?? '(none)'}${intoText(slug)}.`;

/** The same for whoever approves in the browser: the receptionist by its name, and a Flayr face without its id. */
const importSummary = byName((input: z.infer<typeof importInput>): string =>
  input.flayr !== undefined ? `Bring a face from your Flayr account${intoText(input.slug)}.` : importText(input),
);

/**
 * Imports a validated character into the library. Into the library alone, from Flayr or the bundled default, it
 * is a confirmed change: no call changes until an assistant wears it, and wearing it asks (decision 6). Putting
 * it on a receptionist's assistant, or reading a folder on this machine, is approval-required over API and MCP
 * (D41).
 */
export const characterImportOperation: Operation<typeof importInput, typeof importOutput> = {
  name: 'character.import',
  description:
    "Import a character from a local folder, the install's linked Flayr account (--flayr <id>, see `character.flayr.list`), the starter catalogue (--catalogue <id>, see `character.starters`; its licence and credit are shown first and the credit is kept with it) or the bundled default character into this install's library, and with a receptionist named, put it on that receptionist's own assistant. An identical character already in the library is reused. Into the library from Flayr, the catalogue or the default it needs a confirmation; from a folder or onto an assistant it requires terminal confirmation or approval.",
  input: importInput,
  output: importOutput,
  surfaces: { cli: true, api: true, mcp: true },
  approvalRequiredWhen: ({ slug, folder }) => slug !== undefined || folder !== undefined,
  approvalRequiredWhenLabel: 'onto a receptionist (--slug) or from a local folder',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalSummary: importSummary,
  approvalDetails: ({ flayr }) => (flayr === undefined ? [] : [`Its id on Flayr: ${flayr}`]),
  confirm: {
    required: () => true,
    describe: importText,
    scriptable: false,
  },
  async handler(ctx, { slug, folder, default: useDefault, adapter, flayr, catalogue }) {
    const picks = [useDefault === true, folder !== undefined, flayr !== undefined, catalogue !== undefined];
    if (picks.filter(Boolean).length > 1) {
      throw new OperationError('Specify one of --default, --folder, --flayr or --catalogue.');
    }
    if (!picks.some(Boolean)) {
      throw new OperationError(
        'Specify --folder <path>, --flayr <id>, --catalogue <id> or --default to import a character.',
      );
    }
    if ((flayr !== undefined || catalogue !== undefined) && adapter !== undefined) {
      throw new OperationError('A Flayr or catalogue character is imported with its own adapter; leave out --adapter.');
    }

    const entry = catalogue === undefined ? undefined : catalogueEntryOf(catalogue);
    const prepared =
      flayr !== undefined
        ? await fromFlayr(async () => {
            const { key, base } = await linkedFlayr(ctx.home);
            return createFlayrAdapter(key, base).prepareFolder({ [FLAYR_PICK]: flayr });
          })
        : entry !== undefined
          ? await createCatalogueAdapter({ title: '', entries: [entry], skipped: [] })
              .prepareFolder({ [CATALOGUE_PICK]: entry.id })
              .catch((error: unknown) => {
                if (error instanceof CatalogueError) throw new RefusedOperationError(error.message);
                throw new OperationError('The catalogue character could not be downloaded.');
              })
          : undefined;
    try {
      const sourceFolder = prepared?.folder ?? (useDefault ? defaultCharacterDir() : resolve(folder ?? ''));
      const resolvedAdapter =
        flayr !== undefined
          ? FLAYR
          : entry !== undefined
            ? CHARACTER_CATALOGUE
            : useDefault
              ? 'default'
              : (adapter ?? CHARACTER_LOCAL_ID);
      const resolvedSource = prepared?.source ?? (useDefault ? 'default' : sourceFolder);

      const meta = {
        adapter: resolvedAdapter,
        source: resolvedSource,
        ...(entry ? { credit: entry.credit, licence: { name: entry.licence.name, url: entry.licence.url } } : {}),
      };
      const imported =
        slug === undefined
          ? importIntoLibrary(ctx.home, sourceFolder, meta)
          : importCharacterFromFolder(ctx.home, slug, sourceFolder, meta);

      if (!imported.ok) {
        const detail = imported.errors.map((e) => `${e.file}: ${e.message}`).join('; ');
        throw new OperationError(`character validation failed: ${detail}`);
      }

      const id = imported.character.id ?? '';
      return {
        receptionist: slug ?? null,
        id,
        name: imported.character.manifest.name,
        adapter: imported.character.source.adapter,
        source: imported.character.source.source,
        credit: imported.character.source.credit ?? null,
        fallbacks: [...imported.character.fallbacks],
        next: `cardea character show ${slug ?? id}`,
      };
    } finally {
      await prepared?.cleanup?.();
    }
  },
};

const removeInput = z.strictObject(characterRefFields);
const removeOutput = z.strictObject({
  receptionist: z.string().nullable(),
  character: z.string().nullable(),
  removed: z.boolean(),
  next: z.string(),
});

const removeText = ({ id, slug }: z.infer<typeof removeInput>): string =>
  id === undefined ? `Take the face off ${slug}.` : `Remove the face ${id} from the library.`;

/** The same for whoever approves in the browser: the receptionist by its name, the face by who wears it. */
async function removeSummary(input: z.infer<typeof removeInput>, check?: ApprovalCheck): Promise<string> {
  if (input.id === undefined) return byName(removeText)(input, check);
  const face = (await faceNames(check))(input.id);
  return `Remove ${face} from the library.`;
}

/**
 * Removes a character from the library, refused while any assistant wears it and for the default one; or, by
 * --slug, takes the character off that receptionist's own assistant (D41: approval_required over API/MCP).
 */
export const characterRemoveOperation: Operation<typeof removeInput, typeof removeOutput> = {
  name: 'character.remove',
  description:
    "Remove a character from the library by its id; refused while any assistant wears it (naming them) and for the default character. With --slug <receptionist>, take the character off that receptionist's own assistant instead; the library keeps it. Requires terminal confirmation or approval.",
  input: removeInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalSummary: removeSummary,
  confirm: {
    required: () => true,
    describe: removeText,
    scriptable: false,
  },
  async handler(ctx, { id, slug }) {
    const ref = characterRef(ctx.home, { id, slug });
    if (ref.receptionist !== null) {
      const { removed } = removeInstalledCharacter(ctx.home, ref.receptionist);
      return {
        receptionist: ref.receptionist,
        character: ref.id,
        removed,
        next: `cardea settings show ${ref.receptionist}`,
      };
    }
    const character = id as string;
    if (character === DEFAULT_CHARACTER_ID) {
      throw new OperationError('The default character cannot be removed.');
    }
    const wearers = await wearersOf(ctx.home, character);
    if (wearers.length > 0) {
      throw new OperationError(
        `Character ${character} is worn by ${wearers.join(', ')}; give ${wearers.length === 1 ? 'that assistant' : 'those assistants'} another character first.`,
      );
    }
    return {
      receptionist: null,
      character,
      removed: deleteFromLibrary(ctx.home, character),
      next: 'cardea character list',
    };
  },
};

export const CHARACTER_OPERATIONS = [
  characterListOperation,
  characterStartersOperation,
  characterGalleryOperation,
  characterPlaceOperation,
  characterRefreshOperation,
  characterFlayrChangesOperation,
  characterShowOperation,
  characterValidateOperation,
  characterImportOperation,
  characterRemoveOperation,
  characterVoicesOperation,
  characterSampleOperation,
] as const;
