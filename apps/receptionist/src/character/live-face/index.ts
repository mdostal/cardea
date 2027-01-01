// `character.live-face` (PANT-3170): the character's own rigged model on the Meet camera, moved by the
// conversation state and the voice, with the still images whenever a frame misses its 15 fps budget.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { readCharacter } from '../store.js';
import { createFaceDriver, createFrameBudget } from './driver.js';
import { layeredFace } from './layered.js';
import { readFaceModel } from './model.js';
import { faceModelPayload, type LiveFacePayload } from './payload.js';
import { createPictureRenderer } from './picture.js';
import type { PictureFacePayload } from './picture-format.js';
import { createPictureMoves } from './picture-moves.js';
import { hasPictureFace, readPictureFace } from './picture-payload.js';
import { createFaceRenderer } from './renderer.js';
import { createVoiceAnalyser } from './voice.js';

export { type LayeredFrame, type LayeredParts, type LayeredPose, layeredFace } from './layered.js';
export type { LiveFacePayload } from './payload.js';
export type { PictureFacePayload } from './picture-format.js';
export { createVoiceAnalyser, phonemeVisemes, type VoiceAnalyser, type VoiceFrame } from './voice.js';

export const LIVE_FACE_ID = 'character.live-face';
/** The camera's frame budget at 15 fps. */
export const LIVE_FACE_BUDGET_MS = Math.round(1000 / 15);
/** How long the camera stays on stills after a missed frame, and how many falls before it stays there. */
export const LIVE_FACE_COOLDOWN_MS = 5_000;
export const LIVE_FACE_MAX_FALLBACKS = 3;
/**
 * A model to draw when the character has none yet, such as the GNM OpenXR test head converted with
 * `scripts/research/gnm-openxr-head-glb.mjs` of the cardea-ops repository. It is read once per meeting and named on the camera.
 * Process-wide, like `CARDEA_EXPRESSION_MS`, and excluded from runtime operations (D27).
 */
export const LIVE_FACE_TEST_MODEL_ENV = 'CARDEA_LIVE_FACE_TEST_MODEL';

export type LiveFaceLoad = { ok: true; payload: LiveFacePayload; source: string } | { ok: false; reason: string };

/** Reads the receptionist's character model (or the test model) into the camera's live-face payload. */
export function loadLiveFace(
  home: Parameters<typeof readCharacter>[0],
  slug: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): LiveFaceLoad {
  const character = readCharacter(home, slug);
  const model = character?.models[0];
  if (character && model) {
    const path = join(character.dir, model.path);
    let bytes: Buffer;
    try {
      const real = realpathSync(path);
      const inside = relative(realpathSync(character.dir), real);
      if (inside.startsWith('..') || isAbsolute(inside))
        return { ok: false, reason: 'the model is outside the character' };
      bytes = readFileSync(real);
    } catch {
      return { ok: false, reason: 'the face model cannot be read' };
    }
    const read = readFaceModel(bytes);
    if (!read.ok) return { ok: false, reason: `the face model cannot be drawn: ${read.reason}` };
    return { ok: true, payload: faceModelPayload(read.model), source: model.path };
  }
  const test = env[LIVE_FACE_TEST_MODEL_ENV];
  if (!test) return { ok: false, reason: 'the face has no 3D model' };
  let bytes: Buffer;
  try {
    bytes = readFileSync(test);
  } catch {
    return { ok: false, reason: `${LIVE_FACE_TEST_MODEL_ENV} cannot be read` };
  }
  const read = readFaceModel(bytes);
  if (!read.ok) return { ok: false, reason: `the test model cannot be drawn: ${read.reason}` };
  const notice = read.model.testModel ?? 'Test model, not the character';
  return { ok: true, payload: faceModelPayload(read.model, notice), source: LIVE_FACE_TEST_MODEL_ENV };
}

/**
 * The character's picture face (PANT-4773), or undefined when it brings none. One that is there but cannot be
 * used says why.
 */
export function loadPictureFace(
  home: Parameters<typeof readCharacter>[0],
  slug: string,
): { ok: true; payload: PictureFacePayload } | { ok: false; reason: string } | undefined {
  const character = readCharacter(home, slug);
  if (!character || !hasPictureFace(character.dir)) return undefined;
  const read = readPictureFace(character.dir);
  return read.ok ? read : { ok: false, reason: `the picture face cannot be drawn: ${read.reason}` };
}

export interface LiveFaceKit {
  createFaceDriver: typeof createFaceDriver;
  createFrameBudget: typeof createFrameBudget;
  createFaceRenderer: typeof createFaceRenderer;
  createVoiceAnalyser: typeof createVoiceAnalyser;
  /** Draw and move a picture face (PANT-4773). */
  createPictureRenderer: typeof createPictureRenderer;
  createPictureMoves: typeof createPictureMoves;
  /** Picks the 2D face's layers for a pose (PANT-3430). */
  layeredFace: typeof layeredFace;
}

/** The page script that gives the Meet camera the live-face pieces as `window.cardeaLiveFaceKit`. */
export function liveFaceKitScript(): string {
  return [
    "if (location.origin === 'https://meet.google.com' && window === window.top) {",
    '  window.cardeaLiveFaceKit = {',
    `    createFaceDriver: ${createFaceDriver.toString()},`,
    `    createFrameBudget: ${createFrameBudget.toString()},`,
    `    createFaceRenderer: ${createFaceRenderer.toString()},`,
    `    createVoiceAnalyser: ${createVoiceAnalyser.toString()},`,
    `    createPictureRenderer: ${createPictureRenderer.toString()},`,
    `    createPictureMoves: ${createPictureMoves.toString()},`,
    `    layeredFace: ${layeredFace.toString()},`,
    '  };',
    '}',
  ].join('\n');
}
