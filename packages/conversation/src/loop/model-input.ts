// Builds the `ModelInput` for one model call (B4.29). The rules are the
// configured `TrustedRules` object itself, never a copy and never a string
// built from content; everything else is an origin-tagged context part.
import type { TrustedRules } from '../rules.js';
import type { ModelInput } from '../safety-types.js';
import type { ContentPart } from '../turn.js';

/** A text part the engine itself adds as context. Data, like every other part. */
export type SystemNoticePart = Extract<ContentPart, { type: 'text' }> & { origin: 'system_notice' };

/** Wraps engine-written context (forward target ids, a repair request) as an `origin: "system_notice"` part. */
export function systemNotice(text: string): SystemNoticePart {
  return Object.freeze({ type: 'text', text, origin: 'system_notice' });
}

/** The model input for one call: the rules object as configured, then a frozen copy of the context parts. */
export function buildModelInput(rules: TrustedRules, context: readonly ContentPart[]): ModelInput {
  return Object.freeze({ rules, context: Object.freeze([...context]) });
}
