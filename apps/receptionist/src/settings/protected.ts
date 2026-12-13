// The protected settings (B5.24, B5.27): every key of the reserved recording and safety blocks, and
// `notices.include_summary` (channels plan 4.9), that
// `settings set` accepts. Only a person confirming at the CLI prompt changes one, whatever the
// value; no script, `--yes`, API or MCP call can. The `settings.set` operation asks for that
// confirmation and the settings service refuses a change made without it.

export type ProtectedBlock = 'recording' | 'safety' | 'notices';

const PROTECTED_SETTINGS: Readonly<Record<string, ProtectedBlock>> = Object.freeze({
  'recording.audio_default': 'recording',
  'recording.per_call_override': 'recording',
  'recording.announce': 'recording',
  'safety.rules_version': 'safety',
  'safety.operator_segments.add': 'safety',
  'safety.operator_segments.remove': 'safety',
  // Sends caller text to a chat provider (channels plan 4.3, 4.9).
  'notices.include_summary': 'notices',
});

/** The protected block `key` changes, or undefined for any other key, settable or not. */
export const protectedBlockOf = (key: string): ProtectedBlock | undefined =>
  Object.hasOwn(PROTECTED_SETTINGS, key) ? PROTECTED_SETTINGS[key] : undefined;
