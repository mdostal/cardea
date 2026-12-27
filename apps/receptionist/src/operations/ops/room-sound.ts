// Room sound operations (D79, D27): room_sound.show, room_sound.set and room_sound.add.
// The names use an underscore because an operation name holds no capital letter. `set` changes the
// same keys `settings.set` does (room_sound.choice, room_sound.kinds, room_sound.level_dbfs), so
// the audit rows and the stored document are the same whichever is used. `add` copies an operator's
// own WAV file into the install; it reads a path on this machine, so it is approval_required (D41).
import { resolve } from 'node:path';
import { z } from 'zod';
import { addRoomSoundClip, listRoomSoundClips } from '../../room-sound/clips.js';
import { parseRoomSoundKinds, ROOM_SOUND_CHOICES, ROOM_SOUND_KINDS, ROOM_SOUND_LEVEL } from '../../room-sound/kinds.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { settingWords } from './plain-words.js';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

const KEYS = { choice: 'room_sound.choice', kinds: 'room_sound.kinds', level: 'room_sound.level_dbfs' } as const;

const clipRow = z.strictObject({ kind: z.string(), name: z.string(), source: z.enum(['shipped', 'operator']) });

const state = {
  receptionist: z.string(),
  choice: z.string(),
  kinds: z.string(),
  level_dbfs: z.number(),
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
  };
}

const clips = (ctx: OperationContext) =>
  listRoomSoundClips(ctx.home).map(({ kind, name, source }) => ({ kind, name, source }));

const showInput = z.strictObject({ slug: slugField });
const showOutput = z.strictObject({ ...state, clips: z.array(clipRow) });

/** Shows the room sound of one receptionist and the clips this install can play. */
export const roomSoundShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'room_sound.show',
  description:
    "Show a receptionist's room sound (the quiet background under its voice on calls and in meetings): the choice, the kinds random picks from, the level in dBFS, and the clips this install can play.",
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
  choice: z.enum(ROOM_SOUND_CHOICES).optional(),
  kinds: z.string().min(1).max(120).optional(),
  level: z.union([z.number(), z.string().max(8)]).optional(),
});
const setOutput = z.strictObject({ ...state, changed: z.array(z.string()), next: z.string() });

/** Sets the room sound of one receptionist. */
export const roomSoundSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'room_sound.set',
  description:
    "Set a receptionist's room sound. choice: none, home, coffee_shop, traffic, music, office, call_centre, random (random plays one of the ticked kinds per call). kinds: the kinds random picks from, comma-separated (home, coffee_shop, traffic, music, office, call_centre). level: -60 to -20 dBFS (default -30). It applies from the next call or meeting.",
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, choice, kinds, level }) {
    if (choice === undefined && kinds === undefined && level === undefined) {
      throw new OperationError('Give at least one of --choice, --kinds and --level.');
    }
    // Everything is checked before anything is stored, so a bad value changes nothing.
    if (kinds !== undefined && parseRoomSoundKinds(kinds) === undefined) {
      throw new OperationError(`kinds must be one or more of ${ROOM_SOUND_KINDS.join(', ')}, comma-separated.`);
    }
    const levelText = level === undefined ? undefined : String(level).trim();
    if (
      levelText !== undefined &&
      !(
        /^-\d+$/.test(levelText) &&
        Number(levelText) >= ROOM_SOUND_LEVEL.min &&
        Number(levelText) <= ROOM_SOUND_LEVEL.max
      )
    ) {
      throw new OperationError(`level must be a whole number from ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max}.`);
    }
    const changed: string[] = [];
    for (const [key, value] of [
      [KEYS.kinds, kinds],
      [KEYS.level, levelText],
      [KEYS.choice, choice],
    ] as const) {
      if (value === undefined) continue;
      const result = await ctx.services.setSetting(ctx.home, { slug, key, value }, changedBy(ctx));
      if (!result.ok) throw new OperationError(result.reason);
      if (result.changed) changed.push(key);
    }
    return { ...(await read(ctx, slug)), changed, next: `cardea room_sound show ${slug}` };
  },
};

const addInput = z.strictObject({ file: z.string().min(1).max(1024), kind: z.enum(ROOM_SOUND_KINDS) });
const addOutput = z.strictObject({
  kind: z.string(),
  name: z.string(),
  seconds: z.number(),
  replaced: z.boolean(),
  next: z.string(),
});

/** Copies an operator's own clip into the install (never into the repository). */
export const roomSoundAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'room_sound.add',
  description:
    'Add your own room sound clip of a kind: a 16-bit PCM WAV file on this machine, 2 to 60 seconds. It is copied into the install and a kind with its own clips plays those instead of the shipped one. Requires terminal confirmation or approval.',
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ file, kind }) => `Add the sound ${file} as a background sound (${settingWords(kind)}).`,
    scriptable: false,
  },
  async handler(ctx, { file, kind }) {
    const added = addRoomSoundClip(ctx.home, kind, resolve(file));
    if (!added.ok) throw new OperationError(added.reason);
    return {
      kind,
      name: added.clip.name,
      seconds: added.seconds,
      replaced: added.replaced,
      next: `cardea room_sound set <receptionist> --choice ${kind}`,
    };
  },
};

export const ROOM_SOUND_OPERATIONS = [roomSoundShowOperation, roomSoundSetOperation, roomSoundAddOperation] as const;
