// The capability ids of the application (D30 to D32, D59, B4.26). The engine declares `secrets`, `memory`,
// `llm`, `stt` and `tts`; the application reserves eleven more. `channel` is one capability with two
// kinds, `message` and `live`. `translation` (D48) is optional and off by default. `storage` (D59)
// is install-level: where backups, exports and recordings are kept. The earlier ids `calls` and
// `meetings` do not exist.
import { ENGINE_CAPABILITY_IDS, type EngineCapabilityId } from '@cardea/conversation';

/** The eleven capabilities the application reserves on top of the engine's. */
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
  'storage',
  'character',
  'outreach_check',
] as const);

export type ApplicationCapabilityId = (typeof APPLICATION_CAPABILITY_IDS)[number];

/** All sixteen capability ids: the engine's five, then the application's eleven. */
export const CAPABILITY_IDS: readonly CapabilityId[] = Object.freeze([
  ...ENGINE_CAPABILITY_IDS,
  ...APPLICATION_CAPABILITY_IDS,
]);

export type CapabilityId = EngineCapabilityId | ApplicationCapabilityId;

export const BOOKING_CAPABILITY: CapabilityId = 'booking';
/** The read-only calendar (j3-calendar-contract-ics); its busy times count for booking (S13.6). */
export const CALENDAR_READ_CAPABILITY: CapabilityId = 'calendar';

/** What the operator reads of a capability this build has no adapter for. */
export const NOT_AVAILABLE = 'not available in this version';

/** What `adapters list` says of an adapter that is nobody's default and can be chosen. */
export const CAN_BE_CHOSEN = 'can be chosen';

/** What `adapters check` says of a capability the receptionist has no adapter for, when the build has one. */
export const NOT_SET = 'not set for this receptionist';
