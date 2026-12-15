import { z } from 'zod';
import { CHARACTER_STATES, resolveStateImage } from '../../character/format.js';
import { backgroundId, backgroundOptions, placeImage, readInstalledCharacter } from '../../character/store.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

const imageId = z.string().regex(/^[a-f0-9]{64}$/);
const stateName = z.enum(CHARACTER_STATES);
const target = z.union([stateName, z.literal('background')]);
const asset = z.union([imageId, z.string().regex(/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i)]);
const gallery = z.strictObject({ slug: slugField, image: imageId.optional() });
const view = z.strictObject({
  backgrounds: z.array(asset),
  background: asset.nullable(),
  images: z.array(imageId),
  states: z.array(z.strictObject({ state: stateName, image: imageId, fallback: z.boolean() })),
  preview: z.string().nullable(),
});
export const characterGalleryOperation: Operation<typeof gallery, typeof view> = {
  name: 'character.gallery',
  description: 'List imported image IDs and state placements, optionally preview one validated image.',
  input: gallery,
  output: view,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, image }) {
    let preview: string | null = null;
    const installed = readInstalledCharacter(ctx.home, slug, (id, bytes) => {
      if (id === image) preview = bytes.toString('base64');
    });
    if (!installed) return { backgrounds: [], background: null, images: [], states: [], preview: null };
    const { images, manifest } = installed;
    const selected = images.find((i) => i.id === image);
    if (image && !selected) throw new OperationError('Image unavailable. Reload the character.');
    const states = CHARACTER_STATES.map((state) => {
      const path = resolveStateImage(manifest, state);
      const entry = images.find((i) => i.path === path);
      if (!entry) throw new OperationError('Invalid character image.');
      return { state, image: entry.id, fallback: manifest.states[state] === undefined };
    });
    return {
      backgrounds: backgroundOptions(installed).map((value) => backgroundId(installed, value)),
      background: backgroundId(installed, installed.defaultBackground),
      images: images.map((i) => i.id),
      states,
      preview: selected && preview ? `data:image/${selected.format};base64,${preview}` : null,
    };
  },
};

const placement = z.strictObject({ slug: slugField, state: target, image: asset });
const placed = z.strictObject({ receptionist: z.string(), state: target });
export const characterPlaceOperation: Operation<typeof placement, typeof placed> = {
  name: 'character.place',
  description: 'Set a character state image or background after terminal approval.',
  input: placement,
  output: placed,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  class: 'approval_required',
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ slug, state, image }) => `Set ${slug} character state ${state} to ${image}.`,
  },
  async handler(ctx, { slug, state, image }) {
    const installed = readInstalledCharacter(ctx.home, slug);
    if (!installed || !placeImage(installed, state, image))
      throw new OperationError('Image unavailable. Reload the character.');
    return { receptionist: slug, state };
  },
};
