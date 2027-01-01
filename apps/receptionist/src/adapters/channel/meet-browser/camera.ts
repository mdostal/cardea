// Loads a receptionist's validated character images and background into a self-contained payload
// for the real-Chrome Google Meet page's 2D canvas camera (s9-meeting-camera, D65, D67).
// Images stay under the receptionist's own directory and are passed as data URIs so the Meet page
// never reaches back to the operator listener or local filesystem.

import type { Face } from '../../../assistants/face.js';
import { type CharacterStateCue, characterStateCues } from '../../../character/cues.js';
import { defaultCharacterDir } from '../../../character/default.js';
import {
  CHARACTER_DEFAULT_BACKGROUND,
  CHARACTER_STATES,
  type CharacterState,
  isHexColor,
  MOUTH_SHAPES,
  type MouthShape,
} from '../../../character/format.js';
import { readCharacterDir } from '../../../character/library.js';
import {
  type LiveFacePayload,
  loadLiveFace,
  loadPictureFace,
  type PictureFacePayload,
} from '../../../character/live-face/index.js';
import { hasPictureFace } from '../../../character/live-face/picture-payload.js';
import { type InstalledCharacter, readCharacter } from '../../../character/store.js';
import type { MeetCameraMode } from './settings.js';

export const MEET_CAMERA_WIDTH = 1280;
export const MEET_CAMERA_HEIGHT = 720;
export const MEET_CAMERA_FPS = 15;

export interface MeetCameraLayers {
  body: string;
  eyes?: { open: string; closed?: string; wide?: string; squint?: string };
  brows?: { neutral: string; raised?: string; furrowed?: string };
  mouth?: Partial<Record<MouthShape, string>>;
}

export interface MeetCameraConfig {
  /** Either a `#RRGGBB` hex colour or a `data:image/...;base64,...` URI. */
  background: string;
  /** Data URIs for each available character state (always includes `idle` when valid). */
  states: Partial<Record<CharacterState, string>>;
  /** Optional layered 2D art (body, eyes, brows, mouth shapes A–F, G, H, X) as data URIs (D70). */
  layers?: MeetCameraLayers;
  /** The badge and ring drawn for each state but `idle`, so every state shows even with one picture. */
  cues?: Partial<Record<CharacterState, CharacterStateCue>>;
  /**
   * The still pictures were made for a picture face (PANT-4773): one as wide as the camera is drawn edge to
   * edge, where the live face stands, so that the change between them is hardly seen.
   */
  framed?: true;
  /** The operator wrote the whole label: it is drawn as it stands, without a state word beside it. */
  asWritten?: true;
  /**
   * The character's rigged model for `character.live-face` (PANT-3170) or its picture face (PANT-4773); the
   * images above stay the fallback.
   */
  liveFace?: LiveFacePayload | PictureFacePayload;
}

function toDataUri(format: 'png' | 'jpeg' | 'webp', bytes: Buffer): string {
  return `data:image/${format};base64,${bytes.toString('base64')}`;
}

export function cameraConfigFromCharacter(
  character: InstalledCharacter,
  imageBytes: ReadonlyMap<string, Buffer>,
): MeetCameraConfig | undefined {
  const byPath = new Map(character.images.map((img) => [img.path, img]));
  const dataUriForPath = (relPath: string | undefined): string | undefined => {
    if (!relPath) return undefined;
    const img = byPath.get(relPath);
    if (!img) return undefined;
    const bytes = imageBytes.get(img.id);
    return bytes ? toDataUri(img.format, bytes) : undefined;
  };

  const states: Partial<Record<CharacterState, string>> = {};
  for (const state of CHARACTER_STATES) {
    const uri = dataUriForPath(character.manifest.states[state]);
    if (uri) states[state] = uri;
  }
  if (!states.idle) return undefined;

  const background = isHexColor(character.defaultBackground)
    ? character.defaultBackground
    : (dataUriForPath(character.defaultBackground) ??
      character.manifest.palette?.background ??
      CHARACTER_DEFAULT_BACKGROUND);

  let layers: MeetCameraLayers | undefined;
  const manifestLayers = character.manifest.layers;
  if (manifestLayers) {
    const body = dataUriForPath(manifestLayers.body);
    if (body) {
      const eyesOpen = dataUriForPath(manifestLayers.eyes?.open);
      const eyes = eyesOpen
        ? {
            open: eyesOpen,
            ...(dataUriForPath(manifestLayers.eyes?.closed)
              ? { closed: dataUriForPath(manifestLayers.eyes?.closed) }
              : {}),
            ...(dataUriForPath(manifestLayers.eyes?.wide) ? { wide: dataUriForPath(manifestLayers.eyes?.wide) } : {}),
            ...(dataUriForPath(manifestLayers.eyes?.squint)
              ? { squint: dataUriForPath(manifestLayers.eyes?.squint) }
              : {}),
          }
        : undefined;
      const browsNeutral = dataUriForPath(manifestLayers.brows?.neutral);
      const brows = browsNeutral
        ? {
            neutral: browsNeutral,
            ...(dataUriForPath(manifestLayers.brows?.raised)
              ? { raised: dataUriForPath(manifestLayers.brows?.raised) }
              : {}),
            ...(dataUriForPath(manifestLayers.brows?.furrowed)
              ? { furrowed: dataUriForPath(manifestLayers.brows?.furrowed) }
              : {}),
          }
        : undefined;
      const mouth: Partial<Record<MouthShape, string>> = {};
      if (manifestLayers.mouth) {
        for (const shape of MOUTH_SHAPES) {
          const uri = dataUriForPath(manifestLayers.mouth[shape]);
          if (uri) mouth[shape] = uri;
        }
      }
      layers = {
        body,
        ...(eyes ? { eyes } : {}),
        ...(brows ? { brows } : {}),
        ...(Object.keys(mouth).length > 0 ? { mouth } : {}),
      };
    }
  }

  return {
    background,
    states,
    ...(layers ? { layers } : {}),
    cues: characterStateCues(character.manifest.palette),
  };
}

/** Reads the receptionist's installed character and returns its Meet camera payload, or undefined if none. */
export function loadMeetCameraConfig(
  home: Parameters<typeof readCharacter>[0],
  slug: string,
): MeetCameraConfig | undefined {
  const imageBytes = new Map<string, Buffer>();
  const character = readCharacter(home, slug, (id, bytes) => {
    imageBytes.set(id, bytes);
  });
  if (!character) return undefined;
  const config = cameraConfigFromCharacter(character, imageBytes);
  return config && hasPictureFace(character.dir) ? { ...config, framed: true } : config;
}

/**
 * The picture of an assistant that has none of its own (PANT-4774): the bundled default. The camera's label is the
 * assistant's own name, never the picture's, so nobody sits in a meeting as an empty tile.
 */
export function defaultMeetCamera(): MeetCameraConfig | undefined {
  const imageBytes = new Map<string, Buffer>();
  const character = readCharacterDir(defaultCharacterDir(), null, (id, bytes) => {
    imageBytes.set(id, bytes);
  });
  return character ? cameraConfigFromCharacter(character, imageBytes) : undefined;
}

/**
 * The Meet camera for the assistant's face (PANT-3429): `picture` sends the still pictures only, `2d` adds the
 * character's layered 2D art, and `3d` adds its live face on top of both. Whatever is added falls back to what
 * is under it, so a model that cannot be drawn leaves the camera on the 2D art or the stills, and `onStills`
 * hears why and what is drawn instead. A character with a picture face (PANT-4773) is drawn with it for `2d`, and for `3d` without a model. The joiner's `meet_camera: character.live-face` asks for `3d` for every assistant (PANT-3170).
 */
export function loadMeetCamera(
  home: Parameters<typeof readCharacter>[0],
  slug: string,
  face: Face,
  onStills: (reason: string, instead: 'picture face' | 'pictures') => void = () => {},
  env: Readonly<Record<string, string | undefined>> = process.env,
): MeetCameraConfig | undefined {
  const loaded = loadMeetCameraConfig(home, slug);
  if (loaded === undefined) return undefined;
  if (face === 'picture') {
    const { layers: _layers, ...stills } = loaded;
    return stills;
  }
  const drawn = loadPictureFace(home, slug);
  if (face === '3d') {
    const live = loadLiveFace(home, slug, env);
    if (live.ok) return { ...loaded, liveFace: live.payload };
    onStills(live.reason, drawn?.ok ? 'picture face' : 'pictures');
  }
  if (drawn?.ok) return { ...loaded, liveFace: drawn.payload };
  if (drawn) onStills(drawn.reason, 'pictures');
  return loaded;
}

/** The face the camera is asked for: the assistant's own, or `3d` when the joiner's `meet_camera` asks for it. */
export function meetCameraFace(mode: MeetCameraMode, chosen: Face): Face {
  return mode === 'character.live-face' ? '3d' : chosen;
}
