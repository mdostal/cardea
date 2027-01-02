// The capability ids of the application (D30 to D32, D59, B4.26). The engine declares `secrets`, `memory`,
// `llm`, `stt` and `tts`; the application reserves twenty-one more. `channel` is one capability with two
// kinds, `message` and `live`. `translation` (D48) and `room_sound` (D79) are optional and off by default. `storage` (D59)
// is install-level: where backups, exports and recordings are kept. `crm` (s21-crm-gigradar) is read-only: a
// pipeline's suggestion for the value rating, never a CRM Cardea keeps (D87). `lookup` (s24-research) reads one
// company homepage for the call screen on the operator's press; only a host leaves the install. `phone_agent`
// (s28-phone-agent) is a voice agent another company runs on a number: optional, none by default. The earlier ids
// `calls` and `meetings` do not exist. `send_approvals` (PANT-3807) files what Cardea
// would send in the owner's name with an approval service such as Human Review: optional, none by default.
// `meeting_transcript` (s45-after, proposed D184) fetches the transcript a meeting service made itself, after the
// meeting: its adapters are entries of `meetings.joiners`, never a choice of their own. `contact_check` (PANT-4920)
// is asked before a first message to somebody: free, hold or taken; optional, none by default.
import { ENGINE_CAPABILITY_IDS, type EngineCapabilityId } from '@cardea/conversation';

/** The twenty-one capabilities the application reserves on top of the engine's. */
export const APPLICATION_CAPABILITY_IDS = Object.freeze([
  'channel',
  'numbers',
  'voice_runtime',
  'calendar',
  'booking',
  'email',
  'translation',
  'room_sound',
  'embeddings',
  'notes_source',
  'meeting_transcript',
  'storage',
  'character',
  'outreach_check',
  'contacts_sink',
  'crm',
  'contact_check',
  'lookup',
  'phone_agent',
  'send_approvals',
  'host',
] as const);

export type ApplicationCapabilityId = (typeof APPLICATION_CAPABILITY_IDS)[number];

/** All twenty-six capability ids: the engine’s five, then the application’s twenty-one. */
export const CAPABILITY_IDS: readonly CapabilityId[] = Object.freeze([
  ...ENGINE_CAPABILITY_IDS,
  ...APPLICATION_CAPABILITY_IDS,
]);

export type CapabilityId = EngineCapabilityId | ApplicationCapabilityId;

export const VOICE_RUNTIME_CAPABILITY = 'voice_runtime' satisfies CapabilityId;
export const BOOKING_CAPABILITY: CapabilityId = 'booking';

/** What the operator reads of a capability this build has no adapter for. */
export const NOT_AVAILABLE = 'not available in this version';

/** What `adapters list` says of an adapter that is nobody's default and can be chosen. */
export const CAN_BE_CHOSEN = 'can be chosen';

/** What `adapters list` says of an adapter that is planned and not built yet (PANT-3021). */
export const PLANNED = 'planned';

/** What `adapters check` says of a capability the receptionist has no adapter for, when the build has one. */
export const NOT_SET = 'not set for this receptionist';
