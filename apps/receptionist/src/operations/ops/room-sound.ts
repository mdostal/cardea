// Room sound operations (D79, D27, PANT-4293): show, set, preview, add, upload and remove.
// The names use an underscore because an operation name holds no capital letter. `set` changes the
// same keys `settings.set` does (room_sound.choice, room_sound.kinds, room_sound.level_dbfs), so
// the audit rows and the stored document are the same whichever is used. `add` copies an operator's
// own WAV file into the install; it reads a path on this machine, so it is approval_required (D41).
// `upload` does the same with a sound sent by the page, where a signed-in person chose it, and reads no path, so
// it is not. The sounds are the whole install's: a receptionist set to one by name keeps that one, and one set to
// any of them, or to random with `own` ticked, can play a new one from its next call. `preview` changes no setting; like `character.sample` it may
// spend the operator's own speech credit, and only when the call says so.
import { chmodSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { pairedPresence } from '../../assistants/presence.js';
import { readInstalledCharacter } from '../../character/store.js';
import { ttsAdapterIdForProvider } from '../../character/voice.js';
import { cachedVoiceWav } from '../../character/voice-sample.js';
import {
  type AddClipResult,
  addRoomSoundClip,
  clipFileName,
  clipsOfKind,
  listRoomSoundClips,
  ROOM_SOUND_CLIP_LIMITS,
  removeRoomSoundClip,
  storeRoomSoundClip,
} from '../../room-sound/clips.js';
import {
  ANY_OWN_SOUND,
  loweredNote,
  OLD_ROOM_SOUND_NAMES,
  parseRoomSoundKinds,
  parseRoomSoundLevel,
  ROOM_SOUND_CHOICES,
  ROOM_SOUND_KINDS,
  ROOM_SOUND_LEVEL,
  roomSoundNameNow,
} from '../../room-sound/kinds.js';
import { previewRoomSound } from '../../room-sound/preview.js';
import { containedReceptionistDir, type Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';
import { speakSample, voiceFields } from './character-voice.js';
import { slugField } from './fields.js';
import { settingWords } from './plain-words.js';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

const KEYS = {
  choice: 'room_sound.choice',
  kinds: 'room_sound.kinds',
  level: 'room_sound.level_dbfs',
  own: 'room_sound.own',
} as const;

const clipRow = z.strictObject({ kind: z.string(), name: z.string(), source: z.enum(['shipped', 'operator']) });

const state = {
  receptionist: z.string(),
  choice: z.string(),
  kinds: z.string(),
  level_dbfs: z.number(),
  /** The one own sound that the choice `own` plays, or `any`: a different one of them each call. */
  own: z.string(),
};

/** The three room sound settings of a receptionist, read through the settings view. */
async function read(ctx: OperationContext, slug: string) {
  const shown = await ctx.services.showSettings(ctx.home, slug as never);
  if (!shown.ok) throw new OperationError(shown.reason);
  const value = (key: string) => shown.settings.find((row) => row.setting === key)?.value;
  return {
    receptionist: shown.receptionist,
    choice: String(value(KEYS.choice)),
    kinds: String(value(KEYS.kinds)),
    level_dbfs: Number(value(KEYS.level)),
    own: String(value(KEYS.own)),
  };
}

const clips = (ctx: OperationContext) =>
  listRoomSoundClips(ctx.home).map(({ kind, name, source }) => ({ kind, name, source }));

const ownSoundNames = (ctx: OperationContext): string[] => clipsOfKind(ctx.home, 'own').map((clip) => clip.name);
const NO_SUCH_OWN = 'There is no sound of your own with that name. room_sound.show lists them.';

const showInput = z.strictObject({ slug: slugField });
const showOutput = z.strictObject({ ...state, clips: z.array(clipRow) });

/** Shows the room sound of one receptionist and the clips this install can play. */
export const roomSoundShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'room_sound.show',
  description:
    "Show a receptionist's room sound (the quiet background under its voice on calls and in meetings): the choice, the kinds random picks from, the level in dBFS, which of the operator's own sounds the choice own plays (a name, or any), and the clips this install can play.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    return { ...(await read(ctx, slug)), clips: clips(ctx) };
  },
};

const setInput = z.strictObject({
  slug: slugField,
  choice: z.enum([...ROOM_SOUND_CHOICES, ...OLD_ROOM_SOUND_NAMES]).optional(),
  kinds: z.string().min(1).max(120).optional(),
  level: z.union([z.number(), z.string().max(8)]).optional(),
  /** The name of one own sound, or `any`. */
  own: z.string().min(1).max(80).optional(),
});
const setOutput = z.strictObject({
  ...state,
  changed: z.array(z.string()),
  /** Said when something was stored other than as given: a level that was too loud. */
  note: z.string().optional(),
  next: z.string(),
});

/** Sets the room sound of one receptionist. */
export const roomSoundSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'room_sound.set',
  description:
    "Set a receptionist's room sound. choice: none, fan, home, office, coffee_shop, own (the operator's own sound named in own), random (one of the ticked kinds per call). own: the name of one of the operator's own sounds as room_sound.show lists it, or any for a different one of them each call, also of those added later (the default). kinds: the kinds random picks from, comma-separated. level: -60 to -36 dBFS (default -46; -36 is for a busy sales floor; an older louder one, up to -20, is lowered to -36 and the answer says so). It applies from the next call or meeting.",
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, choice, kinds, level, own }) {
    if (choice === undefined && kinds === undefined && level === undefined && own === undefined) {
      throw new OperationError('Give at least one of --choice, --kinds, --level and --own.');
    }
    // Everything is checked before anything is stored, so a bad value changes nothing.
    if (kinds !== undefined && parseRoomSoundKinds(kinds) === undefined) {
      throw new OperationError(`kinds must be one or more of ${ROOM_SOUND_KINDS.join(', ')}, comma-separated.`);
    }
    const levelText = level === undefined ? undefined : String(level).trim();
    if (levelText !== undefined && parseRoomSoundLevel(levelText) === undefined) {
      throw new OperationError(`level must be a whole number from ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max}.`);
    }
    const ownFile = own === undefined || own === ANY_OWN_SOUND ? own : clipFileName(own);
    if (ownFile !== undefined && ownFile !== ANY_OWN_SOUND && !ownSoundNames(ctx).includes(ownFile)) {
      throw new RefusedOperationError(NO_SUCH_OWN);
    }
    const changed: string[] = [];
    for (const [key, value] of [
      [KEYS.kinds, kinds],
      [KEYS.level, levelText],
      [KEYS.own, ownFile],
      [KEYS.choice, choice],
    ] as const) {
      if (value === undefined) continue;
      const result = await ctx.services.setSetting(ctx.home, { slug, key, value }, changedBy(ctx));
      if (!result.ok) throw new OperationError(result.reason);
      if (result.changed) changed.push(key);
    }
    const note = levelText === undefined ? undefined : loweredNote(levelText);
    return {
      ...(await read(ctx, slug)),
      changed,
      ...(note === undefined ? {} : { note }),
      next: `cardea room_sound show ${slug}`,
    };
  },
};

const kindField = z.enum([...ROOM_SOUND_KINDS, ...OLD_ROOM_SOUND_NAMES]).transform(roomSoundNameNow);
const addInput = z.strictObject({
  file: z.string().min(1).max(1024),
  kind: z.enum([...ROOM_SOUND_KINDS, ...OLD_ROOM_SOUND_NAMES]).optional(),
});
const addOutput = z.strictObject({
  kind: z.string(),
  name: z.string(),
  seconds: z.number(),
  next: z.string(),
});

function added(result: AddClipResult): z.infer<typeof addOutput> {
  if (!result.ok) throw new RefusedOperationError(result.reason);
  const { clip, seconds } = result;
  return {
    kind: clip.kind,
    name: clip.name,
    seconds,
    next: `cardea room_sound set <receptionist> --choice ${clip.kind}${clip.kind === 'own' ? ` --own ${clip.name.replace(/\.wav$/, '')}` : ''}`,
  };
}

/** Copies an operator's own clip into the install (never into the repository). */
export const roomSoundAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'room_sound.add',
  description:
    'Add your own room sound: a 16-bit PCM WAV file on this machine, 10 to 120 seconds, with no voices of other people in it. It is copied into the install at the level of the others. Without a kind it is one of your own sounds (choice own); a receptionist set to any of them can play it from its next call. With a kind it plays instead of the shipped one of that kind, for every receptionist. A name that is taken is refused. Requires terminal confirmation or approval.',
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ file, kind }) => `Add the sound ${file} as a background sound (${settingWords(kind ?? 'own')}).`,
    scriptable: false,
  },
  async handler(ctx, { file, kind }) {
    return added(await addRoomSoundClip(ctx.home, roomSoundNameNow(kind ?? 'own'), resolve(file)));
  },
};

/** Two minutes of 16 kHz mono 16-bit sound, which is what the page sends, with room for a header. */
const UPLOAD_MAX_BYTES = ROOM_SOUND_CLIP_LIMITS.maxSeconds * 16_000 * 2 + 4096;
const UPLOAD_MAX_CHARS = Math.ceil(UPLOAD_MAX_BYTES / 3) * 4;

const uploadInput = z.strictObject({
  /** What to call it; reduced to plain characters. */
  name: z.string().trim().min(1).max(60),
  audio: z
    .string()
    .max(UPLOAD_MAX_CHARS, 'the sound is too large: send at most two minutes of 16 kHz mono sound')
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'audio must be a WAV file as base64'),
});

/** Keeps a sound sent by the page as one of the operator's own. */
export const roomSoundUploadOperation: Operation<typeof uploadInput, typeof addOutput> = {
  name: 'room_sound.upload',
  description:
    "Add one of the operator's own room sounds from the bytes of a WAV file (base64, 16-bit PCM, 10 to 120 seconds, at most 16 kHz mono in size). It is checked, brought to the level of the others and kept in the install. A name that is taken is refused, because a receptionist may be using that sound. A receptionist set to any of the operator's own sounds, or to random with own among its kinds, can play it from its next call; no other one does until it is set to it.",
  input: uploadInput,
  output: addOutput,
  surfaces: { cli: false, api: true, mcp: false },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  inputByteCap: UPLOAD_MAX_CHARS + 1024,
  async handler(ctx, { name, audio }) {
    return added(await storeRoomSoundClip(ctx.home, 'own', name, Buffer.from(audio, 'base64')));
  },
};

const removeInput = z.strictObject({
  name: z.string().min(1).max(80),
  kind: kindField.optional(),
});
const removeOutput = z.strictObject({ kind: z.string(), name: z.string(), removed: z.literal(true), left: z.number() });

/** Deletes one of the operator's own sounds. */
export const roomSoundRemoveOperation: Operation<typeof removeInput, typeof removeOutput> = {
  name: 'room_sound.remove',
  description:
    "Delete one of the operator's own room sounds by its name in room_sound.show. The ones that ship with Cardea stay. A receptionist that was set to it plays the soft fan instead.",
  input: removeInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ name }) => `Delete your background sound ${JSON.stringify(clipFileName(name).replace(/\.wav$/, ''))}.`,
    scriptable: true,
  },
  async handler(ctx, { name, kind = 'own' }) {
    const file = clipFileName(name);
    if (!removeRoomSoundClip(ctx.home, kind, file)) {
      throw new RefusedOperationError(NO_SUCH_OWN);
    }
    const left = listRoomSoundClips(ctx.home).filter((one) => one.kind === kind && one.source === 'operator').length;
    return { kind, name: file, removed: true as const, left };
  },
};

/** The file a preview is written to when its sound is not returned. */
const PREVIEW_FILE = 'room-sound-preview.wav';

const previewInput = z.strictObject({
  slug: slugField,
  sound: kindField,
  /** One of the operator's own sounds, when there are several. */
  name: z.string().min(1).max(80).optional(),
  /** The level to hear; the receptionist's own when left out. */
  level: z.union([z.number(), z.string().max(8)]).optional(),
  /** The voice over it, when it is not the stored one: the page plays the voice that is chosen there. */
  voice: voiceFields.optional(),
  /** Without the voice: the sound by itself. */
  alone: z.boolean().optional(),
  /** Make a sample of the voice when none is here yet: this uses the operator's own voice service once. */
  make_voice: z.boolean().optional(),
  /** Return the sound as a data URL; otherwise it is written to a file. */
  audio: z.boolean().optional(),
});
const previewOutput = z.strictObject({
  receptionist: z.string(),
  sound: z.string(),
  name: z.string(),
  level_dbfs: z.number(),
  /**
   * `spoken`: the voice is over it. `needed`: no sample of the voice is here, so nothing was made; ask again
   * with make_voice or alone. `none`: the sound by itself, as asked or because no voice is chosen.
   */
  voice: z.enum(['spoken', 'needed', 'none']),
  /** True when the voice service was used for this preview. */
  used_voice_service: z.boolean(),
  seconds: z.number(),
  audio: z.string().nullable(),
  file: z.string().nullable(),
});

/** The level a call takes, a louder one from before lowered to it, or a refusal. */
function levelOf(text: string): number {
  const parsed = parseRoomSoundLevel(text);
  if (parsed === undefined) {
    throw new RefusedOperationError(
      `level must be a whole number from ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max}.`,
    );
  }
  return parsed.level;
}

/** The voice a receptionist speaks with: the one of the assistant that answers for it, or of its character. */
async function voiceOf(ctx: OperationContext, slug: Slug): Promise<z.infer<typeof voiceFields> | undefined> {
  const stored =
    (await pairedPresence(ctx.home, slug))?.voice ?? readInstalledCharacter(ctx.home, slug)?.manifest.voice;
  return stored?.voice === undefined
    ? undefined
    : {
        voice: stored.voice,
        ...(stored.provider === undefined ? {} : { provider: stored.provider }),
        ...(stored.model === undefined ? {} : { model: stored.model }),
        ...(stored.instructions === undefined ? {} : { instructions: stored.instructions }),
      };
}

/** Makes what a caller would hear: one sound under the receptionist's voice, as a phone line carries it. */
export const roomSoundPreviewOperation: Operation<typeof previewInput, typeof previewOutput> = {
  name: 'room_sound.preview',
  description:
    "Hear a room sound as a caller would: under the receptionist's voice, at the level given, through the same mixer and phone codec as a call. Changes no setting. It uses a voice sample that is already here and never makes one unless make_voice is set, which uses the operator's own voice service once.",
  input: previewInput,
  output: previewOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  outputByteCap: 1024 * 1024,
  async handler(ctx, { slug, sound, name, level, voice, alone, make_voice: make, audio }) {
    const stored = await read(ctx, slug);
    const levelDbfs = level === undefined ? stored.level_dbfs : levelOf(String(level).trim());
    // Without a name, `own` is the one the receptionist is set to.
    const set = sound === 'own' && stored.own !== ANY_OWN_SOUND ? stored.own : undefined;
    const wanted = name === undefined ? set : clipFileName(name);
    const clip = clipsOfKind(ctx.home, sound).find((one) => wanted === undefined || one.name === wanted);
    if (clip === undefined) throw new RefusedOperationError('There is no such sound. room_sound.show lists them.');
    const speaker = alone === true ? undefined : (voice ?? (await voiceOf(ctx, slug)));
    let spoken: Awaited<ReturnType<typeof speakSample>>['sample'] | undefined;
    if (speaker !== undefined) {
      const adapterId = ttsAdapterIdForProvider(speaker.provider ?? 'google');
      if (adapterId === undefined) throw new RefusedOperationError('Unknown speech provider.');
      spoken = cachedVoiceWav(ctx.home, slug, { adapterId, voice: speaker.voice });
      if (spoken === undefined && make === true) {
        spoken = (await speakSample(ctx, { slug, ...speaker, provider: adapterId }, 'wav')).sample;
      }
    }
    const answer = {
      receptionist: slug,
      sound,
      name: clip.name,
      level_dbfs: levelDbfs,
      used_voice_service: spoken?.cached === false,
    };
    if (speaker !== undefined && spoken === undefined) {
      return { ...answer, voice: 'needed' as const, seconds: 0, audio: null, file: null };
    }
    let made: ReturnType<typeof previewRoomSound>;
    try {
      made = previewRoomSound({ clip, levelDbfs, ...(spoken === undefined ? {} : { voice: spoken.audio }) });
    } catch {
      throw new RefusedOperationError('The sample of the voice could not be read. Play the voice again, then this.');
    }
    if (made === undefined) throw new RefusedOperationError('The sound could not be read. Add it again.');
    let file: string | null = null;
    if (audio !== true) {
      const dir = containedReceptionistDir(ctx.home, slug, { mustExist: true });
      if (!dir.ok) throw new OperationError(dir.reason);
      file = join(dir.dir, PREVIEW_FILE);
      writeFileSync(file, made.wav, { mode: 0o600 });
      chmodSync(file, 0o600);
    }
    return {
      ...answer,
      voice: spoken === undefined ? ('none' as const) : ('spoken' as const),
      seconds: made.seconds,
      audio: audio === true ? `data:audio/wav;base64,${made.wav.toString('base64')}` : null,
      file,
    };
  },
};

export const ROOM_SOUND_OPERATIONS = [
  roomSoundShowOperation,
  roomSoundSetOperation,
  roomSoundPreviewOperation,
  roomSoundAddOperation,
  roomSoundUploadOperation,
  roomSoundRemoveOperation,
] as const;
