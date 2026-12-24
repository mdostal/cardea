// Character operations (s9-character-format, D27, D41, D65):
// character.show, character.validate, character.import (approval_required), character.remove (approval_required).
import { resolve } from 'node:path';
import { z } from 'zod';
import { CHARACTER_LOCAL_ID } from '../../adapters/character/local.js';
import { defaultCharacterDir } from '../../character/default.js';
import { CHARACTER_STATES, MOUTH_SHAPES, validateCharacterFolder } from '../../character/format.js';
import { importCharacterFromFolder, readInstalledCharacter, removeInstalledCharacter } from '../../character/store.js';
import { untrusted } from '../../control/untrusted.js';
import { characterGalleryOperation, characterPlaceOperation } from './character-images.js';
import { characterRefreshOperation } from './character-refresh.js';
import { characterSampleOperation, characterVoicesOperation } from './character-voice.js';

export { characterRefreshOperation };

import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

const showInput = z.strictObject({ slug: slugField });
const showOutput = z.strictObject({
  receptionist: z.string(),
  installed: z.boolean(),
  name: untrusted(z.string(), { source: 'operator' }).nullable(),
  adapter: z.string().nullable(),
  source: untrusted(z.string(), { source: 'operator' }).nullable(),
  /** When it was imported or last refreshed (ISO 8601); null when not installed or not recorded. */
  imported_at: z.string().nullable(),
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
});

/** Shows the character currently installed on a receptionist, if any. */
export const characterShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'character.show',
  description:
    'Show the character installed on a receptionist, its source, states, fallbacks and open-character profile.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const installed = readInstalledCharacter(ctx.home, slug);
    if (!installed) {
      return {
        receptionist: slug,
        installed: false,
        name: null,
        adapter: null,
        source: null,
        imported_at: null,
        states: [],
        fallbacks: [],
        defaultBackground: null,
        sheet: null,
        wiki: [],
        hasLayers: false,
        mouthShapes: [],
        models: [],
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
      receptionist: slug,
      installed: true,
      name: installed.manifest.name,
      adapter: installed.source.adapter,
      source: installed.source.source,
      imported_at: installed.source.imported_at || null,
      states: [...providedStates],
      fallbacks: [...installed.fallbacks],
      defaultBackground: installed.defaultBackground,
      sheet,
      wiki: installed.wiki.map((p) => ({ slug: p.slug, title: p.title })),
      hasLayers: Boolean(installed.manifest.layers),
      mouthShapes: [...mouthShapes],
      models: installed.models.map((m) => ({ format: m.format, bytes: m.bytes })),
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
  description: 'Validate a character folder (character.yaml and its images) and list states that fall back to idle.',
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
  slug: slugField,
  folder: z.string().min(1).max(1024).optional(),
  default: z.boolean().optional(),
  adapter: z.string().min(1).max(64).optional(),
});

const importOutput = z.strictObject({
  receptionist: z.string(),
  name: z.string(),
  adapter: z.string(),
  source: z.string(),
  fallbacks: z.array(z.string()),
  next: z.string(),
});

/** Imports a validated character into a receptionist's own directory (D41: approval_required over API/MCP). */
export const characterImportOperation: Operation<typeof importInput, typeof importOutput> = {
  name: 'character.import',
  description:
    'Import a character from a local folder (or the bundled default character) into a receptionist. Requires terminal confirmation or approval.',
  input: importInput,
  output: importOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, folder, default: useDefault }) =>
      useDefault
        ? `Import the default Doorway Voice character into ${slug}.`
        : `Import the character from ${folder ?? '(folder)'} into ${slug}.`,
    scriptable: false,
  },
  async handler(ctx, { slug, folder, default: useDefault, adapter }) {
    if (useDefault && folder) {
      throw new OperationError('Specify either --default or --folder, not both.');
    }
    if (!useDefault && !folder) {
      throw new OperationError('Specify --folder <path> or --default to import a character.');
    }

    const sourceFolder = useDefault ? defaultCharacterDir() : resolve(folder ?? '');
    const resolvedAdapter = useDefault ? 'default' : (adapter ?? CHARACTER_LOCAL_ID);
    const resolvedSource = useDefault ? 'default' : sourceFolder;

    const imported = importCharacterFromFolder(ctx.home, slug, sourceFolder, {
      adapter: resolvedAdapter,
      source: resolvedSource,
    });

    if (!imported.ok) {
      const detail = imported.errors.map((e) => `${e.file}: ${e.message}`).join('; ');
      throw new OperationError(`character validation failed: ${detail}`);
    }

    return {
      receptionist: slug,
      name: imported.character.manifest.name,
      adapter: imported.character.source.adapter,
      source: imported.character.source.source,
      fallbacks: [...imported.character.fallbacks],
      next: `cardea character show ${slug}`,
    };
  },
};

const removeInput = z.strictObject({ slug: slugField });
const removeOutput = z.strictObject({
  receptionist: z.string(),
  removed: z.boolean(),
  next: z.string(),
});

/** Removes the installed character from a receptionist (D41: approval_required over API/MCP). */
export const characterRemoveOperation: Operation<typeof removeInput, typeof removeOutput> = {
  name: 'character.remove',
  description: 'Remove the installed character from a receptionist. Requires terminal confirmation or approval.',
  input: removeInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug }) => `Remove the installed character from ${slug}.`,
    scriptable: false,
  },
  async handler(ctx, { slug }) {
    const { removed } = removeInstalledCharacter(ctx.home, slug);
    return {
      receptionist: slug,
      removed,
      next: `cardea settings show ${slug}`,
    };
  },
};

export const CHARACTER_OPERATIONS = [
  characterGalleryOperation,
  characterPlaceOperation,
  characterRefreshOperation,
  characterShowOperation,
  characterValidateOperation,
  characterImportOperation,
  characterRemoveOperation,
  characterVoicesOperation,
  characterSampleOperation,
] as const;
