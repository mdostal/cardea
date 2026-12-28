import { z } from 'zod';
import { DEFAULT_FACE, drawnFace, FACES, faceOptions } from '../../assistants/face.js';
import { pairedPresence } from '../../assistants/presence.js';
import { readFaces } from '../../assistants/store.js';
import { CHARACTER_STATES, MOUTH_SHAPES, type MouthShape, resolveStateImage } from '../../character/format.js';
import { backgroundId, backgroundOptions, placeImage } from '../../character/store.js';
import { OperationError } from '../registry.js';
import type { ApprovalCheck, Operation } from '../types.js';
import { characterRef, characterRefFields } from './character-ref.js';
import { faceNames, receptionistNames } from './plain-words.js';

const imageId = z.string().regex(/^[a-f0-9]{64}$/);
const stateName = z.enum(CHARACTER_STATES);
const target = z.union([stateName, z.literal('background')]);
const asset = z.union([imageId, z.string().regex(/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i)]);
const galleryLayers = z.strictObject({
  body: imageId,
  eyes: z
    .strictObject({
      open: imageId,
      closed: imageId.optional(),
      wide: imageId.optional(),
      squint: imageId.optional(),
    })
    .optional(),
  brows: z
    .strictObject({
      neutral: imageId,
      raised: imageId.optional(),
      furrowed: imageId.optional(),
    })
    .optional(),
  mouth: z
    .strictObject({
      A: imageId.optional(),
      B: imageId.optional(),
      C: imageId.optional(),
      D: imageId.optional(),
      E: imageId.optional(),
      F: imageId.optional(),
      G: imageId.optional(),
      H: imageId.optional(),
      X: imageId.optional(),
    })
    .optional(),
});
const faceName = z.enum(FACES);
const gallery = z.strictObject({
  ...characterRefFields,
  /** With --slug: the character of the assistant that answers for the receptionist, else its own (PANT-3708). */
  answering: z.boolean().optional(),
  image: imageId.optional(),
});
const view = z.strictObject({
  backgrounds: z.array(asset),
  background: asset.nullable(),
  images: z.array(imageId),
  states: z.array(z.strictObject({ state: stateName, image: imageId, fallback: z.boolean() })),
  preview: z.string().nullable(),
  layers: galleryLayers.optional(),
  /**
   * With --slug, how the receptionist's own assistant (the one wearing this character) has its face drawn
   * (PANT-3429): its choice, what is drawn before anything fails, and what each face needs.
   */
  face: z
    .strictObject({
      assistant: z.string(),
      chosen: faceName,
      drawn: faceName,
      faces: z.array(z.strictObject({ face: faceName, available: z.boolean(), reason: z.string().nullable() })),
    })
    .optional(),
  profile: z
    .strictObject({
      age: z.literal('adult'),
      ai_labeled: z.literal(true),
      wiki: z.array(z.strictObject({ slug: z.string(), title: z.string() })),
      models: z.array(z.strictObject({ format: z.string(), bytes: z.number() })),
      mouthShapes: z.array(z.enum(MOUTH_SHAPES)),
    })
    .optional(),
});
const NO_CHARACTER = { backgrounds: [], background: null, images: [], states: [], preview: null };

export const characterGalleryOperation: Operation<typeof gallery, typeof view> = {
  name: 'character.gallery',
  description:
    "List a character's image IDs and state placements, optionally preview one validated image. Name the character by its library id, or by --slug <receptionist> for the one that receptionist's own assistant wears; with --answering, the one worn by the assistant that answers for that receptionist.",
  input: gallery,
  output: view,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { id, slug, answering, image }) {
    let preview: string | null = null;
    // The assistant a talk with this receptionist is with: its look and its own choice of face.
    const paired = answering && slug !== undefined ? await pairedPresence(ctx.home, slug) : undefined;
    if (paired && paired.characterId === null) return NO_CHARACTER;
    const ref = paired?.characterId ? { id: paired.characterId } : { id, slug };
    const installed = characterRef(ctx.home, ref, (imageId, bytes) => {
      if (imageId === image) preview = bytes.toString('base64');
    }).character;
    if (!installed) return NO_CHARACTER;
    const { images, manifest } = installed;
    const selected = images.find((i) => i.id === image);
    if (image && !selected) throw new OperationError('Image unavailable. Reload the character.');
    const states = CHARACTER_STATES.map((state) => {
      const path = resolveStateImage(manifest, state);
      const entry = images.find((i) => i.path === path);
      if (!entry) throw new OperationError('Invalid character image.');
      return { state, image: entry.id, fallback: manifest.states[state] === undefined };
    });
    const idForPath = (path: string | undefined) => (path ? images.find((i) => i.path === path)?.id : undefined);
    let layers: z.infer<typeof galleryLayers> | undefined;
    if (manifest.layers) {
      const body = idForPath(manifest.layers.body);
      if (body) {
        const eyesOpen = idForPath(manifest.layers.eyes?.open);
        const eyesClosed = idForPath(manifest.layers.eyes?.closed);
        const eyesWide = idForPath(manifest.layers.eyes?.wide);
        const eyesSquint = idForPath(manifest.layers.eyes?.squint);
        const browsNeutral = idForPath(manifest.layers.brows?.neutral);
        const browsRaised = idForPath(manifest.layers.brows?.raised);
        const browsFurrowed = idForPath(manifest.layers.brows?.furrowed);
        const mouth: Partial<Record<MouthShape, string>> = {};
        if (manifest.layers.mouth) {
          for (const shape of MOUTH_SHAPES) {
            const id = idForPath(manifest.layers.mouth[shape]);
            if (id) mouth[shape] = id;
          }
        }
        layers = {
          body,
          ...(eyesOpen
            ? {
                eyes: {
                  open: eyesOpen,
                  ...(eyesClosed ? { closed: eyesClosed } : {}),
                  ...(eyesWide ? { wide: eyesWide } : {}),
                  ...(eyesSquint ? { squint: eyesSquint } : {}),
                },
              }
            : {}),
          ...(browsNeutral
            ? {
                brows: {
                  neutral: browsNeutral,
                  ...(browsRaised ? { raised: browsRaised } : {}),
                  ...(browsFurrowed ? { furrowed: browsFurrowed } : {}),
                },
              }
            : {}),
          ...(Object.keys(mouth).length > 0 ? { mouth } : {}),
        };
      }
    }
    let face: z.infer<typeof view>['face'];
    if (slug !== undefined) {
      const assistant = paired?.assistant ?? slug;
      const chosen = (await readFaces(ctx.home))[assistant] ?? DEFAULT_FACE;
      const options = faceOptions(installed);
      face = {
        assistant,
        chosen,
        drawn: drawnFace(chosen, options),
        faces: options.map((o) => ({ face: o.face, available: o.available, reason: o.reason ?? null })),
      };
    }
    const hasProfile = Boolean(manifest.sheet || installed.wiki.length > 0 || installed.models.length > 0 || layers);
    const mouthShapes = layers?.mouth ? (Object.keys(layers.mouth) as MouthShape[]) : [];
    return {
      backgrounds: backgroundOptions(installed).map((value) => backgroundId(installed, value)),
      background: backgroundId(installed, installed.defaultBackground),
      images: images.map((i) => i.id),
      states,
      preview: selected && preview ? `data:image/${selected.format};base64,${preview}` : null,
      ...(layers ? { layers } : {}),
      ...(face ? { face } : {}),
      ...(hasProfile
        ? {
            profile: {
              age: manifest.sheet?.age ?? 'adult',
              ai_labeled: manifest.sheet?.ai_labeled ?? true,
              wiki: installed.wiki.map((p) => ({ slug: p.slug, title: p.title })),
              models: installed.models.map((m) => ({ format: m.format, bytes: m.bytes })),
              mouthShapes,
            },
          }
        : {}),
    };
  },
};

const placement = z.strictObject({ ...characterRefFields, state: target, image: asset });
const placed = z.strictObject({ receptionist: z.string().nullable(), character: z.string().nullable(), state: target });
const placeText = ({ id, slug, state, image }: z.infer<typeof placement>): string =>
  `Change the picture of ${id === undefined ? slug : `the face ${id}`} for "${state}" to ${image}.`;

/** The same for whoever approves in the browser: whose face it is by name; the picture itself is in the details. */
async function placeSummary(input: z.infer<typeof placement>, check?: ApprovalCheck): Promise<string> {
  const whose =
    input.id === undefined
      ? `the face of ${(await receptionistNames(check, [input.slug ?? '']))(input.slug ?? '')}`
      : (await faceNames(check))(input.id);
  return `Change the picture of ${whose} for "${input.state}".`;
}

export const characterPlaceOperation: Operation<typeof placement, typeof placed> = {
  name: 'character.place',
  description:
    'Set a character state image or background after terminal approval. The library character changes for every assistant that wears it.',
  input: placement,
  output: placed,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  class: 'approval_required',
  approvalSummary: placeSummary,
  approvalDetails: ({ image }) => [`New picture: ${image}`],
  confirm: {
    required: () => true,
    scriptable: false,
    describe: placeText,
  },
  async handler(ctx, { id, slug, state, image }) {
    const ref = characterRef(ctx.home, { id, slug });
    if (!ref.character || !placeImage(ref.character, state, image))
      throw new OperationError('Image unavailable. Reload the character.');
    return { receptionist: ref.receptionist, character: ref.id, state };
  },
};
