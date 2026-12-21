import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret, secretKey } from '@cardea/conversation';
import { z } from 'zod';
import { createFlayrAdapter, FLAYR, FLAYR_KEY, FLAYR_PICK } from '../../adapters/character/flayr.js';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import type { CharacterManifest, ValidatedImage, ValidatedModel } from '../../character/format.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../character/store.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext, OperationServices } from '../types.js';
import { slugField } from './fields.js';

const input = z.strictObject({ slug: slugField });
const output = z.strictObject({ receptionist: z.string(), changed: z.array(z.string()) });
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

function snapshot(dir: string, manifest: CharacterManifest, images: ValidatedImage[], models: ValidatedModel[]) {
  return {
    ...manifest,
    images: images.map((image) => [image.path, digest(readFileSync(join(dir, image.path)))]),
    // A model's id already hashes its path and bytes.
    models: models.map((model) => [model.path, model.id]),
  };
}

// CLI preview and invocation use separate contexts but share the terminal's services.
// Keep only a fingerprint, never a folder or credentials after cancellation.
const previews = new WeakMap<OperationServices, string>();
async function refresh(ctx: OperationContext, slug: string, apply: boolean) {
  const previous = previews.get(ctx.services);
  previews.delete(ctx.services);
  if (ctx.via !== 'cli' || (apply && (!previous || ctx.confirmedVia !== 'prompt')))
    throw new OperationError('Preview and confirm the refresh in the terminal.');
  const initial = readInstalledCharacter(ctx.home, slug);
  if (initial?.source.adapter !== FLAYR) throw new OperationError('This receptionist has no Flayr character.');
  const key = await createLocalSecretBackend({ home: ctx.home, env: {} }).read(secretKey(slug, FLAYR, FLAYR_KEY));
  if (!key) throw new OperationError('Missing Flayr API key.');
  const prepared = await createFlayrAdapter(Secret.of(key)).prepareFolder({ [FLAYR_PICK]: initial.source.source });
  try {
    const valid = prepared.validation;
    if (!valid.ok) throw new OperationError('Flayr character failed validation.');
    const current = readInstalledCharacter(ctx.home, slug);
    if (current?.source.adapter !== FLAYR || current.source.source !== prepared.source)
      throw new OperationError('Installed character changed. Review again.');
    const before = snapshot(current.dir, current.manifest, current.images, current.models);
    const after = snapshot(prepared.folder, valid.manifest, valid.images, valid.models);
    const fingerprint = digest(JSON.stringify([ctx.home, slug, current.source, before, after]));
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
    if (!apply) previews.set(ctx.services, fingerprint);
    else {
      if (previous !== fingerprint) throw new OperationError('Character changed since preview. Review again.');
      const imported = changed.length
        ? importCharacterFromFolder(ctx.home, slug, prepared.folder, current.source)
        : null;
      if (imported && !imported.ok)
        throw new OperationError(
          `Refresh failed validation: ${imported.errors.map((e) => `${e.file}: ${e.message}`).join('; ')}`,
        );
    }
    const summary = lines.length ? `Character data (quoted)\n${lines.join('\n')}` : 'No changes.';
    return { changed, preview: prepared.warning ? `Warning: ${prepared.warning}\n${summary}` : summary };
  } finally {
    await prepared.cleanup?.();
  }
}

export const characterRefreshOperation: Operation<typeof input, typeof output> = {
  name: 'character.refresh',
  description: 'Preview and approve a fresh copy of the installed Flayr character.',
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  class: 'approval_required',
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ slug }) => `Refresh the Flayr character for ${slug}.`,
    async preview(ctx, { slug }) {
      return (await refresh(ctx, slug, false)).preview;
    },
  },
  async handler(ctx, { slug }) {
    return { receptionist: slug, changed: (await refresh(ctx, slug, true)).changed };
  },
};
