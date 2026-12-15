// The capability ids of the application (D30 to D32, B4.26). The engine declares `secrets`, `memory`,
// `llm`, `stt` and `tts`; the application reserves nine more. `channel` is one capability with two
// kinds, `message` and `live`. `translation` (D48) is optional and off by default. The earlier ids
// `calls` and `meetings` do not exist.
import { ENGINE_CAPABILITY_IDS, type EngineCapabilityId } from '@cardea/conversation';

/** The nine capabilities the application reserves on top of the engine's. */
export const APPLICATION_CAPABILITY_IDS = Object.freeze([
  'channel',
  'numbers',
  'voice_runtime',
  'calendar',
  'booking',
  'email',
  'translation',
  'embeddings',
  'notes_source',
  'character',
] as const);

export type ApplicationCapabilityId = (typeof APPLICATION_CAPABILITY_IDS)[number];

/** All fourteen capability ids: the engine's five, then the application's nine. */
export const CAPABILITY_IDS: readonly CapabilityId[] = Object.freeze([
  ...ENGINE_CAPABILITY_IDS,
  ...APPLICATION_CAPABILITY_IDS,
]);

export type CapabilityId = EngineCapabilityId | ApplicationCapabilityId;

export const BOOKING_CAPABILITY: CapabilityId = 'booking';

/** What the operator reads of a capability this build has no adapter for. */
export const NOT_AVAILABLE = 'not available in this version';

/** What `adapters list` says of an adapter that is nobody's default and can be chosen. */
export const CAN_BE_CHOSEN = 'can be chosen';

/** What `adapters check` says of a capability the receptionist has no adapter for, when the build has one. */
export const NOT_SET = 'not set for this receptionist';
