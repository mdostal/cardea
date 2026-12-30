// Where room sounds come from (D79, PANT-4293): the beds that ship with Cardea, next to this file with
// their NOTICE, and the ones an operator adds, which live in the install (`<home>/room-sound/<kind>/`),
// never in the repository and never where a page is served from. The kind `own` is the operator's
// alone; another kind with beds of the operator plays those in place of the shipped one.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HomePath } from '../home/resolve.js';
import {
  OLD_ROOM_SOUND_KINDS,
  OLD_ROOM_SOUND_NAMES,
  pickRoomSoundKind,
  ROOM_SOUND_KINDS,
  ROOM_SOUND_LEVEL,
  type RoomSoundKind,
  type RoomSoundSettings,
} from './kinds.js';
import { createRoomSoundMixer, type RoomSoundMixer } from './mixer.js';
import { readWav, resample, rmsDbfs, type WavAudio, WavError, writeWav } from './pcm.js';

/** What an operator's bed may be. Under ten seconds a listener hears it come round. */
export const ROOM_SOUND_CLIP_LIMITS = Object.freeze({
  /** Two minutes of 48 kHz stereo; the page sends far less. */
  maxBytes: 24 * 1024 * 1024,
  minSeconds: 10,
  maxSeconds: 120,
  perKind: 10,
  /** Quieter than this is taken for a silent file. */
  minDbfs: -70,
});

/** How an operator's bed is kept: at most this rate, at this level, with nothing far above it. */
const KEPT = Object.freeze({ rate: 16_000, dbfs: -26, crest: 4 });

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** The folder of the clips that ship with Cardea. */
export const shippedClipsDir = (): string => fileURLToPath(new URL('./clips', import.meta.url));

export const shippedClipPath = (kind: RoomSoundKind): string => join(shippedClipsDir(), `${kind}.wav`);

/** The operator's own beds of an install, all kinds. */
export const operatorBedsRoot = (home: HomePath): string => join(home, 'room-sound');

/** The folder of an install's own clips of one kind. */
export const operatorClipsDir = (home: HomePath, kind: RoomSoundKind): string => join(operatorBedsRoot(home), kind);

/** The folder of a kind, and those of the old names that are this kind now. */
const operatorDirs = (home: HomePath, kind: RoomSoundKind): string[] => [
  operatorClipsDir(home, kind),
  ...OLD_ROOM_SOUND_NAMES.filter((old) => OLD_ROOM_SOUND_KINDS[old] === kind).map((old) =>
    join(operatorBedsRoot(home), old),
  ),
];

export interface RoomSoundClip {
  kind: RoomSoundKind;
  name: string;
  source: 'shipped' | 'operator';
  path: string;
}

function operatorClips(home: HomePath, kind: RoomSoundKind): RoomSoundClip[] {
  return operatorDirs(home, kind)
    .filter((dir) => existsSync(dir))
    .flatMap((dir) =>
      readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.wav'))
        .map((entry) => ({ kind, name: entry.name, source: 'operator' as const, path: join(dir, entry.name) })),
    )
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

/** The bed as it is kept: mono, its level set, and what stands far above it (a door, a dog) rounded off. */
function keptBed(audio: WavAudio): Buffer {
  const rate = Math.min(KEPT.rate, audio.sampleRate);
  const samples = resample(audio.samples, audio.sampleRate, rate);
  let mean = 0;
  for (const sample of samples) mean += sample / samples.length;
  let sum = 0;
  for (const sample of samples) sum += (sample - mean) ** 2;
  const rms = Math.sqrt(sum / samples.length) || 1;
  const level = 32768 * 10 ** (KEPT.dbfs / 20);
  const kept = samples.map((sample) => Math.round(Math.tanh((sample - mean) / rms / KEPT.crest) * KEPT.crest * level));
  return writeWav(kept, rate, 'mu-law');
}

/**
 * Keeps an operator's WAV as a bed of the kind, after checking that it is what the mixer can play. It is
 * written anew from its samples, so nothing else that was in the file is kept.
 */
export function storeRoomSoundClip(
  home: HomePath,
  kind: RoomSoundKind,
  given: string,
  bytes: Uint8Array,
): AddClipResult {
  const limits = ROOM_SOUND_CLIP_LIMITS;
  if (bytes.byteLength > limits.maxBytes) {
    return { ok: false, reason: `The sound is larger than ${limits.maxBytes / 1024 / 1024} MB.` };
  }
  let audio: WavAudio;
  try {
    audio = readWav(bytes);
  } catch (error) {
    if (!(error instanceof WavError)) throw error;
    return { ok: false, reason: `The sound cannot be used: ${error.message}. Save it as a 16-bit PCM WAV file.` };
  }
  const seconds = audio.samples.length / audio.sampleRate;
  if (seconds < limits.minSeconds || seconds > limits.maxSeconds) {
    return {
      ok: false,
      reason: `The sound must be ${limits.minSeconds} to ${limits.maxSeconds} seconds long; a minute is best.`,
    };
  }
  if (rmsDbfs(audio.samples) < limits.minDbfs) return { ok: false, reason: 'The sound is silent.' };
  const dir = operatorClipsDir(home, kind);
  const name = clipFileName(given);
  const path = join(dir, name);
  const existing = operatorClips(home, kind);
  const replaced = existing.some((clip) => clip.path === path);
  if (!replaced && existing.length >= limits.perKind) {
    return { ok: false, reason: `There are already ${limits.perKind} sounds of this kind; delete one first.` };
  }
  // Never write through a link someone put where the sound goes, or where its folder is.
  for (const at of [operatorBedsRoot(home), dir, path]) {
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) {
      return { ok: false, reason: 'A link is in the way of this sound in the install; remove it first.' };
    }
  }
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  writeFileSync(path, keptBed(audio), { mode: FILE_MODE });
  return { ok: true, clip: { kind, name, source: 'operator', path }, seconds: Math.round(seconds * 10) / 10, replaced };
}

/** Keeps a WAV file on this machine as an operator's bed. It is read once; later edits to it change nothing. */
export function addRoomSoundClip(home: HomePath, kind: RoomSoundKind, file: string): AddClipResult {
  let bytes: Buffer;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return { ok: false, reason: 'The sound is not a file.' };
    if (stat.size > ROOM_SOUND_CLIP_LIMITS.maxBytes) {
      return {
        ok: false,
        reason: `The sound is larger than ${ROOM_SOUND_CLIP_LIMITS.maxBytes / 1024 / 1024} MB.`,
      };
    }
    bytes = readFileSync(file);
  } catch {
    return { ok: false, reason: 'The sound could not be read; give the path of a WAV file on this machine.' };
  }
  return storeRoomSoundClip(home, kind, basename(file), bytes);
}

/** Deletes one of the operator's own beds; false when there is none of that name. A shipped one is never touched. */
export function removeRoomSoundClip(home: HomePath, kind: RoomSoundKind, name: string): boolean {
  const clip = operatorClips(home, kind).find((one) => one.name === name);
  if (clip === undefined) return false;
  rmSync(clip.path);
  return true;
}

/** The samples of a clip at the rate of the stream it goes into. Undefined when it cannot be read. */
export function loadRoomSoundClip(clip: Pick<RoomSoundClip, 'path'>, sampleRate: number): Int16Array | undefined {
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

/** What a caller hears while people are rung and no room sound is on: Cardea's own soft music, with no voice over it. */
export function openHoldMusic(sampleRate: number): RoomSoundMixer | undefined {
  const path = join(shippedClipsDir(), 'hold_music.wav');
  const samples = loadRoomSoundClip({ path }, sampleRate);
  if (samples === undefined) return undefined;
  const levelDbfs = ROOM_SOUND_LEVEL.oldMax;
  return createRoomSoundMixer({ clip: samples, sampleRate, levelDbfs, maxDbfs: levelDbfs });
}
