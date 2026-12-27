// `character.refresh` and `character.flayr.changes` (S9.14, s20-flayr-pick-import): a fresh copy of a Flayr
// character, shown before it applies. The changes are Flayr's own text, so they are quoted and `untrusted` to API
// and MCP clients (D47). At the terminal the preview is confirmed at the prompt; over the API, MCP and the browser
// a refresh only asks (D41), carrying the fingerprint of the changes the asker saw, and applies only if Flayr still
// gives the same. D110 lets a signed-in person approve a previewed library refresh in the browser.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { createFlayrAdapter, FLAYR, FLAYR_PICK } from '../../adapters/character/flayr.js';
import { flayrBaseUrl, readFlayrKeyFor } from '../../character/flayr-account.js';
import { type InstalledCharacter, importIntoLibrary } from '../../character/library.js';
import { importCharacterFromFolder } from '../../character/store.js';
import { untrusted } from '../../control/untrusted.js';
import { OperationError, RejectedApprovalError } from '../registry.js';
import type { ApprovalCheck, Operation, OperationContext, OperationServices } from '../types.js';
import { FLAYR_NOT_LINKED, fromFlayr, linkedFlayr } from './character-flayr.js';
import { characterRef, characterRefFields, wearersOf } from './character-ref.js';
import { byName, faceNames } from './plain-words.js';

const fingerprintField = z.string().regex(/^[a-f0-9]{64}$/);
const input = z.strictObject({
  ...characterRefFields,
  /** The fingerprint `character.flayr.changes` gave for the changes the asker reviewed. */
  expect: fingerprintField.optional(),
});
const output = z.strictObject({
  receptionist: z.string().nullable(),
  id: z.string().nullable(),
  changed: z.array(z.string()),
});
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
type Ref = { id?: string | undefined; slug?: string | undefined };

function snapshot(
  dir: string,
  { manifest, images, models, manner }: Pick<InstalledCharacter, 'manifest' | 'images' | 'models' | 'manner'>,
) {
  return {
    ...manifest,
    images: images.map((image) => [image.path, digest(readFileSync(join(dir, image.path)))]),
    // A model's id already hashes its path and bytes.
    models: models.map((model) => [model.path, model.id]),
    // Last: it can be long, and a cut preview still shows every other change.
    ...(manner === undefined ? {} : { manner }),
  };
}

function flayrCharacter(ctx: OperationContext, ref: Ref) {
  const found = characterRef(ctx.home, ref);
  if (found.character?.source.adapter !== FLAYR) {
    throw new OperationError(
      ref.slug === undefined ? 'This is not a Flayr character.' : 'This receptionist has no Flayr character.',
    );
  }
  return { ...found, character: found.character };
}

/**
 * Downloads the character again and compares it with what is stored. `apply` replaces it: in place for a library
 * character named by id, and for a receptionist's own by a new import it then wears, as before.
 */
async function compare(ctx: OperationContext, ref: Ref) {
  const initial = flayrCharacter(ctx, ref);
  // A library character uses the install's linked account; a receptionist's own keeps using its own key.
  const { key, base } =
    ref.slug === undefined
      ? await linkedFlayr(ctx.home)
      : { key: own(await readFlayrKeyFor(ctx.home, ref.slug)), base: await flayrBaseUrl(ctx.home) };
  const prepared = await fromFlayr(() =>
    createFlayrAdapter(key, base).prepareFolder({ [FLAYR_PICK]: initial.character.source.source }),
  );
  try {
    const valid = prepared.validation;
    if (!valid.ok) throw new OperationError('Flayr character failed validation.');
    const current = flayrCharacter(ctx, ref).character;
    if (current.source.source !== prepared.source || current.id !== initial.character.id)
      throw new OperationError('Installed character changed. Review again.');
    const before = snapshot(current.dir, current);
    const after = snapshot(prepared.folder, valid);
    const fingerprint = digest(
      JSON.stringify([ctx.home, ref.id ?? null, ref.slug ?? null, current.source, before, after]),
    );
    const changed: string[] = [];
    const lines: string[] = [];
    for (const field of Object.keys({ ...before, ...after }) as (keyof typeof before)[]) {
      if (JSON.stringify(before[field]) === JSON.stringify(after[field])) continue;
      changed.push(field);
      lines.push(
        field === 'images'
          ? 'Image content changed'
          : field === 'models'
            ? '3D models changed'
            : `${field}  ${JSON.stringify(before[field] ?? null)} → ${JSON.stringify(after[field] ?? null)}`,
      );
    }
    const summary = lines.length ? `Character data (quoted)\n${lines.join('\n')}` : 'No changes.';
    return {
      id: current.id,
      receptionist: initial.receptionist,
      changed,
      fingerprint,
      preview: prepared.warning ? `Warning: ${prepared.warning}\n${summary}` : summary,
      apply() {
        if (!changed.length) return;
        const imported =
          ref.slug === undefined
            ? importIntoLibrary(ctx.home, prepared.folder, current.source, { id: current.id ?? undefined })
            : importCharacterFromFolder(ctx.home, ref.slug, prepared.folder, current.source);
        if (!imported.ok)
          throw new OperationError(
            `Refresh failed validation: ${imported.errors.map((e) => `${e.file}: ${e.message}`).join('; ')}`,
          );
      },
      cleanup: async () => prepared.cleanup?.(),
    };
  } catch (error) {
    await prepared.cleanup?.();
    throw error;
  }
}

function own(key: string | undefined): Secret {
  if (!key) throw new OperationError(FLAYR_NOT_LINKED);
  return Secret.of(key);
}

// CLI preview and invocation use separate contexts but share the terminal's services.
// Keep only a fingerprint, never a folder or credentials after cancellation.
const previews = new WeakMap<OperationServices, string>();

const changesOutput = z.strictObject({
  receptionist: z.string().nullable(),
  id: z.string().nullable(),
  changed: z.array(z.string()),
  /** What would change, Flayr's own words quoted. */
  preview: untrusted(z.string(), { source: 'operator' }),
  /** Pass it as `expect` to `character.refresh`, so what applies is what was shown. */
  expect: z.string(),
  /** Show the assistants affected alongside the approval. */
  worn_by: z.array(z.string()),
});

export const characterFlayrChangesOperation: Operation<z.ZodObject<typeof characterRefFields>, typeof changesOutput> = {
  name: 'character.flayr.changes',
  description:
    "Show what a refresh of a Flayr character would change, without changing anything. Name it by its library id, or by --slug <receptionist> for the one that receptionist's own assistant wears. Pass the returned `expect` to `character.refresh`.",
  input: z.strictObject(characterRefFields),
  output: changesOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, ref) {
    const found = await compare(ctx, ref);
    try {
      return {
        receptionist: found.receptionist,
        id: found.id,
        changed: found.changed,
        preview: found.preview,
        expect: found.fingerprint,
        worn_by: found.id === null ? [] : await wearersOf(ctx.home, found.id),
      };
    } finally {
      await found.cleanup();
    }
  },
};

const refreshText = ({ id, slug }: z.infer<typeof input>): string =>
  slug !== undefined
    ? `Bring the face of ${slug} up to date from Flayr.`
    : `Bring the face ${id ?? ''} up to date from Flayr.`;

/** The same for whoever approves in the browser: the receptionist by its name, the face by who wears it. */
async function refreshSummary(asked: z.infer<typeof input>, check?: ApprovalCheck): Promise<string> {
  if (asked.id === undefined) return byName(refreshText)(asked, check);
  return `Bring ${(await faceNames(check))(asked.id)} up to date from Flayr.`;
}

export const characterRefreshOperation: Operation<typeof input, typeof output> = {
  name: 'character.refresh',
  description:
    "Preview and approve a fresh copy of a Flayr character: by its library id, or by --slug <receptionist> for the one that receptionist's own assistant wears. Over the API, MCP and the browser it only asks; pass `expect` from `character.flayr.changes`. A signed-in person with access to all receptionists can approve a previewed library refresh in the browser, even for a character in use. Other refreshes require terminal approval.",
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  class: 'approval_required',
  terminalOnlyWhen: ({ id, slug, expect }) => slug !== undefined || id === undefined || expect === undefined,
  approvalSummary: refreshSummary,
  confirm: {
    required: () => true,
    scriptable: false,
    describe: refreshText,
    async preview(ctx, { id, slug }) {
      previews.delete(ctx.services);
      if (ctx.via !== 'cli') throw new OperationError('Preview and confirm the refresh in the terminal.');
      const found = await compare(ctx, { id, slug });
      try {
        previews.set(ctx.services, found.fingerprint);
        return found.preview;
      } finally {
        await found.cleanup();
      }
    },
  },
  async handler(ctx, { id, slug, expect }) {
    const previous = previews.get(ctx.services);
    previews.delete(ctx.services);
    // What was reviewed: the changes an asker saw, carried with the approval, or the terminal's own preview.
    const approved = ctx.approvalId !== undefined && expect !== undefined;
    const reviewed = approved ? expect : ctx.confirmedVia === 'prompt' ? previous : undefined;
    if (ctx.via !== 'cli' || reviewed === undefined)
      throw new OperationError('Preview and confirm the refresh in the terminal.');
    const found = await compare(ctx, { id, slug });
    try {
      if (found.fingerprint !== reviewed) {
        const message = 'Character changed since preview. Review again.';
        throw approved ? new RejectedApprovalError('stale', message) : new OperationError(message);
      }
      found.apply();
      return { receptionist: found.receptionist, id: found.id, changed: found.changed };
    } finally {
      await found.cleanup();
    }
  },
};
