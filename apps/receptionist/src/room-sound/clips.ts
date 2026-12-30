// Where room sounds come from (D79, PANT-4293): the beds that ship with Cardea, next to this file with
// their NOTICE, and the ones an operator adds, which live in the install (`<home>/room-sound/<kind>/`),
// never in the repository and never where a page is served from. The kind `own` is the operator's
// alone; another kind with beds of the operator plays those in place of the shipped one.
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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
import {
  blankWav,
  muLawEncodeSample,
  type OpenWav,
  openWav,
  readWav,
  resample,
  resampleInto,
  WAV_HEAD,
  WavError,
} from './pcm.js';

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

/** `room.wav` and a mark as `room-<mark>.wav`, no longer than a stored name may be. */
const marked = (name: string, mark: string | number): string =>
  clipFileName(`${name.slice(0, -'.wav'.length).slice(0, NAME_MAX - 1 - String(mark).length)}-${mark}`);

/**
 * The operator's clips of a kind, each under a name of its own that `clipFileName` leaves as it is. Two folders of
 * old names can hold a file of the same name, and both are this kind now: the later one gets its folder's name on.
 */
function operatorClips(home: HomePath, kind: RoomSoundKind): RoomSoundClip[] {
  const files = operatorDirs(home, kind)
    .filter((dir) => existsSync(dir))
    .flatMap((dir) =>
      readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.wav'))
        .map((entry) => ({ dir, file: entry.name, name: clipFileName(entry.name) }))
        // A file that already has its stored name keeps it.
        .sort((a, b) => Number(a.name !== a.file) - Number(b.name !== b.file) || a.file.localeCompare(b.file)),
    );
  const taken = new Set<string>();
  return files
    .map(({ dir, file, name: plain }) => {
      let name = plain;
      if (taken.has(name)) name = marked(plain, basename(dir));
      for (let n = 2; taken.has(name); n += 1) name = marked(plain, n);
      taken.add(name);
      return { kind, name, source: 'operator' as const, path: join(dir, file) };
    })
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

/** The clips a receptionist can hear of this kind: of the operator's own only the one it is set to, unless that is any. */
export function clipsFor(
  home: HomePath,
  settings: Pick<RoomSoundSettings, 'own'>,
  kind: RoomSoundKind,
): RoomSoundClip[] {
  const clips = clipsOfKind(home, kind);
  return kind === 'own' && settings.own !== undefined ? clips.filter((clip) => clip.name === settings.own) : clips;
}

export type AddClipResult = { ok: true; clip: RoomSoundClip; seconds: number } | { ok: false; reason: string };

/** The longest stored name, without its `.wav`. */
const NAME_MAX = 48;

/** The stored name of an operator's file: its own, reduced to plain characters. */
export function clipFileName(file: string): string {
  const stem = basename(file)
    .replace(/\.wav$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, NAME_MAX)
    // After the cut, so that a name cleaned twice stays the same.
    .replace(/-+$/, '');
  return `${stem === '' ? 'clip' : stem}.wav`;
}

/** How many samples are worked on before other work gets its turn: a few milliseconds. */
const SLICE = 65_536;

/** Lets whatever waits, such as the sound of a running call, go first. */
export type Pause = () => Promise<void>;
const letOthersGo: Pause = () => new Promise((resolve) => setImmediate(resolve));

async function inSlices(length: number, pause: Pause, work: (start: number, end: number) => void): Promise<void> {
  for (let at = 0; at < length; at += SLICE) {
    work(at, Math.min(length, at + SLICE));
    await pause();
  }
}

/**
 * The bed as it is kept: mono, its level set, and what stands far above it (a door, a dog) rounded off. Undefined
 * for a silent file. Two minutes of sound take most of a second, so it is done in slices: calls run meanwhile.
 */
async function keptBed(wav: OpenWav, pause: Pause): Promise<Buffer | undefined> {
  const read = new Int16Array(wav.frames);
  let power = 0;
  await inSlices(read.length, pause, (start, end) => {
    wav.read(read, start, end);
    for (let i = start; i < end; i += 1) power += (read[i] as number) ** 2;
  });
  if (Math.sqrt(power / read.length) < 32768 * 10 ** (ROOM_SOUND_CLIP_LIMITS.minDbfs / 20)) return undefined;

  const rate = Math.min(KEPT.rate, wav.sampleRate);
  let samples = read;
  if (rate !== wav.sampleRate) {
    samples = new Int16Array(Math.max(1, Math.floor((read.length * rate) / wav.sampleRate)));
    await inSlices(samples.length, pause, (start, end) =>
      resampleInto(read, wav.sampleRate, rate, samples, start, end),
    );
  }
  let sum = 0;
  let squares = 0;
  await inSlices(samples.length, pause, (start, end) => {
    for (let i = start; i < end; i += 1) {
      const sample = samples[i] as number;
      sum += sample;
      squares += sample * sample;
    }
  });
  const mean = sum / samples.length;
  const rms = Math.sqrt(Math.max(0, squares / samples.length - mean * mean)) || 1;
  const level = 32768 * 10 ** (KEPT.dbfs / 20);
  const out = blankWav(samples.length, rate, 'mu-law');
  await inSlices(samples.length, pause, (start, end) => {
    for (let i = start; i < end; i += 1) {
      const value = Math.tanh(((samples[i] as number) - mean) / rms / KEPT.crest) * KEPT.crest * level;
      out[WAV_HEAD + i] = muLawEncodeSample(value);
    }
  });
  return out;
}

/**
 * Keeps an operator's WAV as a bed of the kind, after checking that it is what the mixer can play. It is
 * written anew from its samples, so nothing else that was in the file is kept. The beds are the whole install's:
 * one is never put in the place of another, because a receptionist may be playing that.
 */
export async function storeRoomSoundClip(
  home: HomePath,
  kind: RoomSoundKind,
  given: string,
  bytes: Uint8Array,
  pause: Pause = letOthersGo,
): Promise<AddClipResult> {
  const limits = ROOM_SOUND_CLIP_LIMITS;
  if (bytes.byteLength > limits.maxBytes) {
    return { ok: false, reason: `The sound is larger than ${limits.maxBytes / 1024 / 1024} MB.` };
  }
  let wav: OpenWav;
  try {
    wav = openWav(bytes);
  } catch (error) {
    if (!(error instanceof WavError)) throw error;
    return { ok: false, reason: `The sound cannot be used: ${error.message}. Save it as a 16-bit PCM WAV file.` };
  }
  const seconds = wav.frames / wav.sampleRate;
  if (seconds < limits.minSeconds || seconds > limits.maxSeconds) {
    return {
      ok: false,
      reason: `The sound must be ${limits.minSeconds} to ${limits.maxSeconds} seconds long; a minute is best.`,
    };
  }
  const dir = operatorClipsDir(home, kind);
  const name = clipFileName(given);
  const path = join(dir, name);
  const inTheWay = (): string | undefined => {
    // Never write through a link someone put where the sound goes, or where its folder is.
    for (const at of [operatorBedsRoot(home), dir, path]) {
      if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) {
        return 'A link is in the way of this sound in the install; remove it first.';
      }
    }
    const existing = operatorClips(home, kind);
    if (existing.some((clip) => clip.name === name) || existsSync(path)) {
      return 'There is already a sound with this name, and a receptionist may be using it. Give this one another name, or delete that one first.';
    }
    return existing.length >= limits.perKind
      ? `There are already ${limits.perKind} sounds of this kind; delete one first.`
      : undefined;
  };
  const refused = inTheWay();
  if (refused !== undefined) return { ok: false, reason: refused };
  const bed = await keptBed(wav, pause);
  if (bed === undefined) return { ok: false, reason: 'The sound is silent.' };
  // Asked again: another sound may have come while this one was made.
  const meanwhile = inTheWay();
  if (meanwhile !== undefined) return { ok: false, reason: meanwhile };
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  // Written beside its place and then renamed, so a call never reads half a sound.
  const partial = `${path}.${randomUUID()}.part`;
  try {
    writeFileSync(partial, bed, { mode: FILE_MODE, flag: 'wx' });
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
  return { ok: true, clip: { kind, name, source: 'operator', path }, seconds: Math.round(seconds * 10) / 10 };
}

/** Keeps a WAV file on this machine as an operator's bed. It is read once; later edits to it change nothing. */
export async function addRoomSoundClip(home: HomePath, kind: RoomSoundKind, file: string): Promise<AddClipResult> {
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
  /** What should have played and is gone or cannot be read, when another sound plays in its place. */
  missing?: string;
}

/**
 * The room sound of one call or meeting, or undefined for none: picks the kind (one of the ticked
 * kinds for `random`), one of its clips, a start point, and sets the level. When that clip cannot be read,
 * the others the receptionist may play are tried, then the shipped one (for a sound of one's own, the soft
 * fan). A sound of one's own that was chosen by name is never replaced by another of them.
 */
export function openRoomSound(
  home: HomePath,
  settings: RoomSoundSettings,
  sampleRate: number,
  random: () => number = Math.random,
): OpenedRoomSound | undefined {
  // `own` alone always plays something; among the kinds of `random` it counts only while there is one.
  const kind = pickRoomSoundKind(
    settings,
    random,
    (one) => settings.choice === one || clipsFor(home, settings, one).length > 0,
  );
  if (kind === undefined) return undefined;
  const clips = clipsFor(home, settings, kind);
  const at = Math.min(clips.length - 1, Math.floor(random() * clips.length));
  const picked = clips[at];
  const shipped = kind === 'own' ? 'fan' : kind;
  const inOrder: RoomSoundClip[] = [
    ...(picked === undefined ? [] : [picked, ...clips.slice(at + 1), ...clips.slice(0, at)]),
    { kind: shipped, name: `${shipped}.wav`, source: 'shipped', path: shippedClipPath(shipped) },
  ];
  for (const clip of inOrder) {
    const samples = loadRoomSoundClip(clip, sampleRate);
    if (samples === undefined) continue;
    return {
      kind: clip.kind,
      clip,
      mixer: createRoomSoundMixer({ clip: samples, sampleRate, levelDbfs: settings.level_dbfs, random }),
      ...(clip === picked ? {} : { missing: picked?.name ?? settings.own ?? kind }),
    };
  }
  return undefined;
}

/** What a caller hears while people are rung and no room sound is on: Cardea's own soft music, with no voice over it. */
export function openHoldMusic(sampleRate: number): RoomSoundMixer | undefined {
  const path = join(shippedClipsDir(), 'hold_music.wav');
  const samples = loadRoomSoundClip({ path }, sampleRate);
  if (samples === undefined) return undefined;
  const levelDbfs = ROOM_SOUND_LEVEL.oldMax;
  return createRoomSoundMixer({ clip: samples, sampleRate, levelDbfs, maxDbfs: levelDbfs });
}
