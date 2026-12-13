// The reserved `safety` block of a receptionist's settings (B5.24): which version of the shipped
// fixed rules it runs on and the operator's own segments that follow them. The fixed text is
// engine code; only the operator, at a terminal, changes this block, and every change is audited
// with the rules hash before and after, never the text. Nothing a conversation runs imports this
// module (B5.27); E2 reads the block through the composition root.
import { composeRules, FIXED_RULES, type FixedRules } from '@cardea/conversation';
import type { SettingsDocument } from './schema.js';

/** The fixed rules versions this build ships; a stored `rules_version` must be one of them. */
export const SHIPPED_RULES: readonly FixedRules[] = Object.freeze([FIXED_RULES]);

export const SHIPPED_RULES_VERSIONS: readonly number[] = SHIPPED_RULES.map((rules) => rules.version);

/** The longest operator segment, as the settings schema stores it. */
export const SEGMENT_MAX_CHARS = 4000;

/** The most operator segments one receptionist holds. */
export const SEGMENTS_MAX = 64;

export type SafetyBlock = SettingsDocument['safety'];

/** The shipped fixed rules of `version`, or undefined when this build does not ship it. */
export function fixedRulesFor(version: number): FixedRules | undefined {
  return SHIPPED_RULES.find((rules) => rules.version === version);
}

/** The composed rules of a safety block: the fixed rules of its version and its segments. */
export function rulesOf(safety: SafetyBlock): { text: string; hash: string } {
  const fixed = fixedRulesFor(safety.rules_version);
  if (fixed === undefined) throw new Error(`fixed rules version ${safety.rules_version} is not shipped`);
  return composeRules(fixed, safety.operator_segments);
}

/** The rules hash of a safety block: the SHA-256 hex of its composed rules text. */
export const rulesHashOf = (safety: SafetyBlock): string => rulesOf(safety).hash;
