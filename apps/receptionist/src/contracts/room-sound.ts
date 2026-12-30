// Room sound contract (D79): an optional capability on the voice path. An adapter gives the quiet
// background bed of one call or meeting; the voice path mixes it under the receptionist's voice and
// stops it when a person takes the conversation. Nothing a caller says reaches it.
import type { HomePath } from '../home/resolve.js';
import type { RoomSoundClip } from '../room-sound/clips.js';
import type { RoomSoundKind, RoomSoundSettings } from '../room-sound/kinds.js';
import type { RoomSoundMixer } from '../room-sound/mixer.js';

/** The capability id the registry reserves for room sound. */
export const ROOM_SOUND_CAPABILITY = 'room_sound' as const;

export interface RoomSoundRequest {
  home: HomePath;
  /** The receptionist's choice, ticked kinds and level. */
  settings: RoomSoundSettings;
  /** The rate of the stream the bed is mixed into. */
  sampleRate: number;
  /** Picks the kind (for `random`), the clip and the start point. */
  random?: () => number;
}

/** The bed of one call or meeting. */
export interface RoomSoundBed {
  kind: RoomSoundKind;
  clip: RoomSoundClip;
  mixer: RoomSoundMixer;
  /** What should have played and could not be read, when this plays in its place. */
  missing?: string;
}

export interface RoomSoundAdapter {
  /** The bed for one call or meeting; undefined for `none` or when no clip can be read. Never throws. */
  open(request: RoomSoundRequest): RoomSoundBed | undefined;
}
