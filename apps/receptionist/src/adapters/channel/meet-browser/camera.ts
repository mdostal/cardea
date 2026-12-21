// Loads a receptionist's validated character images and background into a self-contained payload
// for the real-Chrome Google Meet page's 2D canvas camera (s9-meeting-camera, D65, D67).
// Images stay under the receptionist's own directory and are passed as data URIs so the Meet page
// never reaches back to the operator listener or local filesystem.

import { type CharacterStateCue, characterStateCues } from '../../../character/cues.js';
import {
  CHARACTER_DEFAULT_BACKGROUND,
  CHARACTER_STATES,
  type CharacterState,
  isHexColor,
  MOUTH_SHAPES,
  type MouthShape,
} from '../../../character/format.js';
import { type LiveFacePayload, loadLiveFace } from '../../../character/live-face/index.js';
import { type InstalledCharacter, readInstalledCharacter } from '../../../character/store.js';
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
  /** The character's rigged model for `character.live-face` (PANT-3170); the images above stay the fallback. */
  liveFace?: LiveFacePayload;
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
  home: Parameters<typeof readInstalledCharacter>[0],
  slug: string,
): MeetCameraConfig | undefined {
  const imageBytes = new Map<string, Buffer>();
  const character = readInstalledCharacter(home, slug, (id, bytes) => {
    imageBytes.set(id, bytes);
  });
  if (!character) return undefined;
  return cameraConfigFromCharacter(character, imageBytes);
}

/**
 * The Meet camera for the joiner's `meet_camera` setting: the stills, plus the character's live face for
 * `character.live-face`. The live face needs the stills to fall back on; a model that cannot be drawn
 * leaves the camera on the stills, and `onStills` hears why.
 */
export function loadMeetCamera(
  home: Parameters<typeof readInstalledCharacter>[0],
  slug: string,
  mode: MeetCameraMode,
  onStills: (reason: string) => void = () => {},
  env: Readonly<Record<string, string | undefined>> = process.env,
): MeetCameraConfig | undefined {
  const stills = loadMeetCameraConfig(home, slug);
  if (stills === undefined || mode !== 'character.live-face') return stills;
  const face = loadLiveFace(home, slug, env);
  if (!face.ok) {
    onStills(face.reason);
    return stills;
  }
  return { ...stills, liveFace: face.payload };
}
