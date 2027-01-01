// How an assistant's face is drawn on the Talk page and the meeting camera (PANT-3429): the worn character's
// still picture, its layered 2D art or picture face (PANT-4773), or its 3D model. One choice per assistant, the same on both surfaces.
//
// A choice the character has no files for cannot be made, and says why. A face that cannot be drawn when it is
// shown (or drops below the frame limit) falls back without holding up the call: 3D to 2D when there is 2D art,
// then to the picture, which is always there.
import type { InstalledCharacter } from '../character/library.js';

export const FACES = ['picture', '2d', '3d'] as const;
export type Face = (typeof FACES)[number];

/** What an assistant with no choice stored is drawn as. */
export const DEFAULT_FACE: Face = 'picture';

export interface FaceOption {
  face: Face;
  available: boolean;
  /** Why it cannot be chosen; set only when it is unavailable. */
  reason?: string;
}

/** Which faces `character` has files for, in `FACES` order. The picture is always there. */
export function faceOptions(
  character: Pick<InstalledCharacter, 'manifest' | 'images' | 'models' | 'pictureFace'> | null,
): FaceOption[] {
  const body = character?.manifest.layers?.body;
  const layered = body !== undefined && character?.images.some((i) => i.path === body) === true;
  const modelled = character !== null && character.models.length > 0;
  return [
    { face: 'picture', available: true },
    layered || character?.pictureFace !== undefined
      ? { face: '2d', available: true }
      : { face: '2d', available: false, reason: noFiles(character, 'has no layered 2D art') },
    modelled
      ? { face: '3d', available: true }
      : { face: '3d', available: false, reason: noFiles(character, 'has no 3D model') },
  ];
}

function noFiles(character: object | null, what: string): string {
  return character === null ? 'the assistant wears no face' : `the face ${what}`;
}

/** The faces to try for `chosen`, best first, each one the character has files for; the last is the picture. */
export function faceFallbacks(chosen: Face, options: readonly FaceOption[]): Face[] {
  const has = (face: Face) => options.some((o) => o.face === face && o.available);
  const order: Face[] = chosen === '3d' ? ['3d', '2d', 'picture'] : chosen === '2d' ? ['2d', 'picture'] : ['picture'];
  return order.filter((face) => face === 'picture' || has(face));
}

/** The face drawn for `chosen` before anything fails: the first of its fallbacks. */
export function drawnFace(chosen: Face, options: readonly FaceOption[]): Face {
  return faceFallbacks(chosen, options)[0] ?? 'picture';
}
