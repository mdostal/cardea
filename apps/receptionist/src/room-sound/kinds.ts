// Room sound (D79, PANT-4293): the quiet background a caller hears under the receptionist's voice. The
// kinds are fixed: four soft beds that ship with Cardea, and `own`, the beds an operator added.

/** The beds that ship with Cardea. */
export const SHIPPED_ROOM_SOUND_KINDS = ['fan', 'home', 'office', 'coffee_shop'] as const;

/** The kinds of room a bed can be. */
export const ROOM_SOUND_KINDS = [...SHIPPED_ROOM_SOUND_KINDS, 'own'] as const;
export type RoomSoundKind = (typeof ROOM_SOUND_KINDS)[number];

/** What a receptionist is set to: nothing, one kind, or one of its ticked kinds per call. */
export const ROOM_SOUND_CHOICES = ['none', ...ROOM_SOUND_KINDS, 'random'] as const;
export type RoomSoundChoice = (typeof ROOM_SOUND_CHOICES)[number];

/**
 * The names of the clips up to 0.1 that are gone, each with the nearest bed there is now. They are still
 * read wherever a kind is, in what an install stored and in what a script gives.
 */
export const OLD_ROOM_SOUND_KINDS = Object.freeze({
  traffic: 'fan',
  music: 'fan',
  call_centre: 'office',
} as const satisfies Record<string, RoomSoundKind>);
type OldKind = keyof typeof OLD_ROOM_SOUND_KINDS;
export const OLD_ROOM_SOUND_NAMES = Object.keys(OLD_ROOM_SOUND_KINDS) as [OldKind, ...OldKind[]];

/** A name as it is called now. */
export const roomSoundNameNow = <T extends string>(name: T): Exclude<T, OldKind> | RoomSoundKind =>
  Object.hasOwn(OLD_ROOM_SOUND_KINDS, name)
    ? OLD_ROOM_SOUND_KINDS[name as unknown as OldKind]
    : (name as Exclude<T, OldKind>);

/**
 * The level of the room sound, in dBFS (RMS). It stays far under speech; the loudest is for a busy sales
 * floor. Up to 0.1 a level could be as loud as `oldMax`: such a stored level is brought down to `max`.
 */
export const ROOM_SOUND_LEVEL = Object.freeze({ default: -46, min: -60, max: -36, oldMax: -20 });

/**
 * A level as it is set, or undefined when it is none. One that was allowed up to 0.1 and is too loud today is
 * lowered to the loudest, like a stored one, so a script written then goes on.
 */
export function parseRoomSoundLevel(value: string): { level: number; lowered: boolean } | undefined {
  const { min, max, oldMax } = ROOM_SOUND_LEVEL;
  const given = Number(value);
  if (!/^-\d+$/.test(value) || given < min || given > oldMax) return undefined;
  return { level: Math.min(given, max), lowered: given > max };
}

/** What an answer says when a level was lowered; undefined when it was not. */
export function loweredNote(value: string): string | undefined {
  const parsed = parseRoomSoundLevel(value);
  return parsed?.lowered
    ? `The level ${value} is louder than a room sound may be now. It was lowered to ${parsed.level}.`
    : undefined;
}

export const isRoomSoundKind = (value: string): value is RoomSoundKind =>
  (ROOM_SOUND_KINDS as readonly string[]).includes(value);

/** What a receptionist's room sound is set to, with the defaults filled in. */
export interface RoomSoundSettings {
  choice: RoomSoundChoice;
  /** The kinds `random` picks from. */
  kinds: readonly RoomSoundKind[];
  level_dbfs: number;
  /** The file name of the one sound of the operator's own that `own` plays; without it, any of them, one per call. */
  own?: string;
}

/** How "any of mine" is written where a name of an own sound can stand. No file name is this: each ends in `.wav`. */
export const ANY_OWN_SOUND = 'any';

export const ROOM_SOUND_DEFAULTS: RoomSoundSettings = Object.freeze({
  choice: 'none',
  // Not `own`: a bed added for one receptionist is not heard at another nobody chose it for.
  kinds: SHIPPED_ROOM_SOUND_KINDS,
  level_dbfs: ROOM_SOUND_LEVEL.default,
});

/**
 * The kind one call or meeting gets: the set kind, or for `random` one of the ticked kinds that
 * has a clip. Undefined means no room sound.
 */
export function pickRoomSoundKind(
  settings: RoomSoundSettings,
  random: () => number = Math.random,
  available: (kind: RoomSoundKind) => boolean = () => true,
): RoomSoundKind | undefined {
  if (settings.choice === 'none') return undefined;
  if (settings.choice !== 'random') return available(settings.choice) ? settings.choice : undefined;
  const pool = settings.kinds.filter(available);
  if (pool.length === 0) return undefined;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}

/** A comma-separated list of kinds in its stored form (in the order of the kinds), or undefined when it is not one. */
export function parseRoomSoundKinds(value: string): string | undefined {
  const given = value.split(',').map((one) => one.trim());
  if (new Set(given).size !== given.length) return undefined;
  const named = given.map(roomSoundNameNow);
  if (!named.every(isRoomSoundKind)) return undefined;
  return ROOM_SOUND_KINDS.filter((kind) => named.includes(kind)).join(',');
}

/** One choice as it is stored, or undefined when it is not one. */
export function parseRoomSoundChoice(value: string): RoomSoundChoice | undefined {
  const now = roomSoundNameNow(value);
  return ROOM_SOUND_CHOICES.find((one) => one === now);
}
