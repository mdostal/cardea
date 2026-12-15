// Loads a receptionist's validated character images and background into a self-contained payload
// for the real-Chrome Google Meet page's 2D canvas camera (s9-meeting-camera, D65, D67).
// Images stay under the receptionist's own directory and are passed as data URIs so the Meet page
// never reaches back to the operator listener or local filesystem.
import {
  CHARACTER_DEFAULT_BACKGROUND,
  CHARACTER_STATES,
  type CharacterState,
  isHexColor,
} from '../../../character/format.js';
import { type InstalledCharacter, readInstalledCharacter } from '../../../character/store.js';
import type { HomePath } from '../../../home/resolve.js';

export const MEET_CAMERA_WIDTH = 1280;
export const MEET_CAMERA_HEIGHT = 720;
export const MEET_CAMERA_FPS = 15;

export interface MeetCameraConfig {
  /** Either a `#RRGGBB` hex colour or a `data:image/...;base64,...` URI. */
  background: string;
  /** Data URIs for each available character state (always includes `idle` when valid). */
  states: Partial<Record<CharacterState, string>>;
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

  return { background, states };
}

/** Reads the receptionist's installed character and returns its Meet camera payload, or undefined if none. */
export function loadMeetCameraConfig(home: HomePath, slug: string): MeetCameraConfig | undefined {
  const imageBytes = new Map<string, Buffer>();
  const character = readInstalledCharacter(home, slug, (id, bytes) => {
    imageBytes.set(id, bytes);
  });
  if (!character) return undefined;
  return cameraConfigFromCharacter(character, imageBytes);
}
