// Where room sound clips come from (D79): the ones that ship with Cardea, next to this file with
// their NOTICE, and the ones an operator adds, which live in the install (`<home>/room-sound/<kind>/`)
// and never in the repository. A kind with operator clips plays those; otherwise the shipped one.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HomePath } from '../home/resolve.js';
import { pickRoomSoundKind, ROOM_SOUND_KINDS, type RoomSoundKind, type RoomSoundSettings } from './kinds.js';
import { createRoomSoundMixer, type RoomSoundMixer } from './mixer.js';
import { readWav, resample, rmsDbfs, WavError } from './pcm.js';

/** What an operator's clip may be. Short and small: it loops. */
export const ROOM_SOUND_CLIP_LIMITS = Object.freeze({
  maxBytes: 6 * 1024 * 1024,
  minSeconds: 2,
  maxSeconds: 60,
  perKind: 20,
  /** Quieter than this is taken for a silent file. */
  minDbfs: -80,
});

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** The folder of the clips that ship with Cardea. */
export const shippedClipsDir = (): string => fileURLToPath(new URL('./clips', import.meta.url));

export const shippedClipPath = (kind: RoomSoundKind): string => join(shippedClipsDir(), `${kind}.wav`);

/** The folder of an install's own clips of one kind. */
export const operatorClipsDir = (home: HomePath, kind: RoomSoundKind): string => join(home, 'room-sound', kind);

export interface RoomSoundClip {
  kind: RoomSoundKind;
  name: string;
  source: 'shipped' | 'operator';
  path: string;
}

function operatorClips(home: HomePath, kind: RoomSoundKind): RoomSoundClip[] {
  const dir = operatorClipsDir(home, kind);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.wav'))
    .map((entry) => ({ kind, name: entry.name, source: 'operator' as const, path: join(dir, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every clip this install can play: per kind the operator's own, and the shipped one. */
export function listRoomSoundClips(home: HomePath): RoomSoundClip[] {
  return ROOM_SOUND_KINDS.flatMap((kind) => {
    const shipped = shippedClipPath(kind);
    return [
      ...operatorClips(home, kind),
      ...(existsSync(shipped) ? [{ kind, name: `${kind}.wav`, source: 'shipped' as const, path: shipped }] : []),
    ];
  });
}

/** The clips a call of this kind chooses from: the operator's when there are any, else the shipped one. */
export function clipsOfKind(home: HomePath, kind: RoomSoundKind): RoomSoundClip[] {
  const own = operatorClips(home, kind);
  if (own.length > 0) return own;
  const shipped = shippedClipPath(kind);
  return existsSync(shipped) ? [{ kind, name: `${kind}.wav`, source: 'shipped', path: shipped }] : [];
}

export type AddClipResult =
  { ok: true; clip: RoomSoundClip; seconds: number; replaced: boolean } | { ok: false; reason: string };

/** The stored name of an operator's file: its own, reduced to plain characters. */
export function clipFileName(file: string): string {
  const stem = basename(file)
    .replace(/\.wav$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${stem === '' ? 'clip' : stem}.wav`;
}

/**
 * Copies an operator's WAV file into the install as a clip of the kind, after checking that it is
 * what the mixer can play. The source file is read once; later edits to it change nothing.
 */
export function addRoomSoundClip(home: HomePath, kind: RoomSoundKind, file: string): AddClipResult {
  const limits = ROOM_SOUND_CLIP_LIMITS;
  let bytes: Buffer;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return { ok: false, reason: 'The clip is not a file.' };
    if (stat.size > limits.maxBytes) {
      return {
        ok: false,
        reason: `The clip is larger than ${limits.maxBytes / 1024 / 1024} MB; a room sound loops, so keep it short.`,
      };
    }
    bytes = readFileSync(file);
  } catch {
    return { ok: false, reason: 'The clip could not be read; give the path of a WAV file on this machine.' };
  }
  let seconds: number;
  try {
    const audio = readWav(bytes);
    seconds = audio.samples.length / audio.sampleRate;
    if (seconds < limits.minSeconds || seconds > limits.maxSeconds) {
      return { ok: false, reason: `The clip must be ${limits.minSeconds} to ${limits.maxSeconds} seconds long.` };
    }
    if (rmsDbfs(audio.samples) < limits.minDbfs) return { ok: false, reason: 'The clip is silent.' };
  } catch (error) {
    if (!(error instanceof WavError)) throw error;
    return { ok: false, reason: `The clip cannot be used: ${error.message}. Save it as a 16-bit PCM WAV file.` };
  }
  const dir = operatorClipsDir(home, kind);
  const name = clipFileName(file);
  const path = join(dir, name);
  const existing = operatorClips(home, kind);
  const replaced = existing.some((clip) => clip.name === name);
  if (!replaced && existing.length >= limits.perKind) {
    return { ok: false, reason: `This kind already has ${limits.perKind} clips; remove one from the install first.` };
  }
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  // Never write through a link someone put where the clip goes.
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    return { ok: false, reason: 'A link is in the way of this clip in the install; remove it first.' };
  }
  writeFileSync(path, bytes, { mode: FILE_MODE });
  return { ok: true, clip: { kind, name, source: 'operator', path }, seconds: Math.round(seconds * 10) / 10, replaced };
}

/** The samples of a clip at the rate of the stream it goes into. Undefined when it cannot be read. */
export function loadRoomSoundClip(clip: RoomSoundClip, sampleRate: number): Int16Array | undefined {
  try {
    const audio = readWav(readFileSync(clip.path));
    return audio.samples.length < 2 ? undefined : resample(audio.samples, audio.sampleRate, sampleRate);
  } catch {
    return undefined;
  }
}

export interface OpenedRoomSound {
  kind: RoomSoundKind;
  clip: RoomSoundClip;
  mixer: RoomSoundMixer;
}

/**
 * The room sound of one call or meeting, or undefined for none: picks the kind (one of the ticked
 * kinds for `random`), one of its clips, a start point, and sets the level. A clip that cannot be
 * read gives no room sound, never a failed call.
 */
export function openRoomSound(
  home: HomePath,
  settings: RoomSoundSettings,
  sampleRate: number,
  random: () => number = Math.random,
): OpenedRoomSound | undefined {
  const kind = pickRoomSoundKind(settings, random, (one) => clipsOfKind(home, one).length > 0);
  if (kind === undefined) return undefined;
  const clips = clipsOfKind(home, kind);
  const clip = clips[Math.min(clips.length - 1, Math.floor(random() * clips.length))];
  if (clip === undefined) return undefined;
  const samples = loadRoomSoundClip(clip, sampleRate);
  if (samples === undefined) return undefined;
  return {
    kind,
    clip,
    mixer: createRoomSoundMixer({ clip: samples, sampleRate, levelDbfs: settings.level_dbfs, random }),
  };
}
