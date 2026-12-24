// The receptionist types (R0.15). A type is code data: it names the level and the rules a new
// receptionist starts with. Whatever the type, a new receptionist may not respond on its own until
// a person turns that on (hold by default).
import { CAPABILITY_IDS } from '../capabilities.js';
import {
  type Level,
  RESPONSE_RULES_VERSION,
  SAFETY_RULES_VERSION,
  SETTINGS_VERSION,
  type SettingsDocument,
  type TypeId,
} from './schema.js';

/** The memory adapter a new receptionist starts on; it lives in the receptionist's own file. */
export const DEFAULT_MEMORY_ADAPTER = 'memory.builtin';

export interface TypePreset {
  type: TypeId;
  title: string;
  level: Level;
  /** The memory adapter a new receptionist of this type gets, or null when the setup asks for it. */
  memory: string | null;
}

export const TYPE_PRESETS: Readonly<Record<TypeId, TypePreset>> = Object.freeze({
  'incoming-calls': {
    type: 'incoming-calls',
    title: 'Answers incoming calls and takes a message',
    level: 'basic',
    memory: DEFAULT_MEMORY_ADAPTER,
  },
  full: {
    type: 'full',
    title: 'Screens callers in conversation, then forwards or books',
    level: 'responding',
    memory: DEFAULT_MEMORY_ADAPTER,
  },
  'internal-call-centre': {
    type: 'internal-call-centre',
    title: 'Answers for a team; the setup asks which memory to use',
    level: 'responding',
    memory: null,
  },
  // S13.18 (PANT-3241): takes the arrivals the install desk suspects. It never responds on its own; the
  // desk drafts its one neutral question from fixed text and only the operator's own check clears anyone.
  'cautious-screener': {
    type: 'cautious-screener',
    title: 'Screens suspected scams from the desk; only your own check clears a sender',
    level: 'basic',
    memory: DEFAULT_MEMORY_ADAPTER,
  },
});

/** The type of a receptionist created without one, and of a home that predates settings. */
export const DEFAULT_TYPE: TypeId = 'incoming-calls';

/** The settings a new receptionist of `type` starts with. */
export function defaultSettings(
  type: TypeId = DEFAULT_TYPE,
  capabilities: readonly string[] = CAPABILITY_IDS,
): SettingsDocument {
  const preset = TYPE_PRESETS[type];
  return {
    settings_version: SETTINGS_VERSION,
    type: preset.type,
    level: preset.level,
    // Never taken from the preset: responding is turned on by a person, with a confirmation.
    response_rules: { version: RESPONSE_RULES_VERSION, may_respond: false },
    // No silent default for audio: null means nobody has chosen yet.
    recording: { audio_default: null, per_call_override: true, announce: true },
    safety: { rules_version: SAFETY_RULES_VERSION, operator_segments: [] },
    adapters: Object.fromEntries(
      capabilities.map((capability) => [
        capability,
        capability === 'memory' && preset.memory !== null ? { id: preset.memory, settings: {} } : null,
      ]),
    ),
  };
}
