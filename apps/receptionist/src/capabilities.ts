// The capability ids of the application (D30 to D32, B4.26). The engine declares `secrets`, `memory`,
// `llm`, `stt` and `tts`; the application reserves six more. `channel` is one capability with two
// kinds, `message` and `live`. `translation` (D48) is optional and off by default. The earlier ids
// `calls` and `meetings` do not exist.
import { ENGINE_CAPABILITY_IDS, type EngineCapabilityId } from '@cardea/conversation';

/** The six capabilities the application reserves on top of the engine's. */
export const APPLICATION_CAPABILITY_IDS = Object.freeze([
  'channel',
  'numbers',
  'voice_runtime',
  'calendar',
  'email',
  'translation',
] as const);

export type ApplicationCapabilityId = (typeof APPLICATION_CAPABILITY_IDS)[number];

/** All eleven capability ids: the engine's five, then the application's six. */
export const CAPABILITY_IDS: readonly CapabilityId[] = Object.freeze([
  ...ENGINE_CAPABILITY_IDS,
  ...APPLICATION_CAPABILITY_IDS,
]);

export type CapabilityId = EngineCapabilityId | ApplicationCapabilityId;

/** What `adapters list` says of a capability no receptionist can use yet. */
export const NOT_AVAILABLE = 'not available in this version';
