// Room sound (D79): the quiet background a caller hears under the receptionist's voice. The kinds
// are fixed; an operator ticks the ones a receptionist may use and adds clips of a kind.

/** The kinds of room a clip can be. */
export const ROOM_SOUND_KINDS = ['home', 'coffee_shop', 'traffic', 'music', 'office', 'call_centre'] as const;
export type RoomSoundKind = (typeof ROOM_SOUND_KINDS)[number];

/** What a receptionist is set to: nothing, one kind, or one of its ticked kinds per call. */
export const ROOM_SOUND_CHOICES = ['none', ...ROOM_SOUND_KINDS, 'random'] as const;
export type RoomSoundChoice = (typeof ROOM_SOUND_CHOICES)[number];

/** What each choice is, as the wizard and the settings show it. */
export const ROOM_SOUND_LABELS: Readonly<Record<RoomSoundChoice, string>> = Object.freeze({
  none: 'None (silence under the voice)',
  home: 'Home (a fan, a computer running)',
  coffee_shop: 'Light coffee shop',
  traffic: 'Light traffic',
  music: 'Very low background music',
  office: 'Office with light chatter',
  call_centre: 'Call centre with a lot of chatter',
  random: 'Random (one per call from the ones ticked)',
});

/** The level of the room sound, in dBFS (RMS). It stays well under speech. */
export const ROOM_SOUND_LEVEL = Object.freeze({ default: -30, min: -60, max: -20 });

export const isRoomSoundKind = (value: string): value is RoomSoundKind =>
  (ROOM_SOUND_KINDS as readonly string[]).includes(value);

/** What a receptionist's room sound is set to, with the defaults filled in. */
export interface RoomSoundSettings {
  choice: RoomSoundChoice;
  /** The kinds `random` picks from. */
  kinds: readonly RoomSoundKind[];
  level_dbfs: number;
}

export const ROOM_SOUND_DEFAULTS: RoomSoundSettings = Object.freeze({
  choice: 'none',
  kinds: ROOM_SOUND_KINDS,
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
  const named = value.split(',').map((one) => one.trim());
  if (named.length === 0 || !named.every(isRoomSoundKind) || new Set(named).size !== named.length) return undefined;
  return ROOM_SOUND_KINDS.filter((kind) => named.includes(kind)).join(',');
}
