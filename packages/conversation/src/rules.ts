// Trusted rules (D38, B4.29). The fixed conversation rules come only from
// shipped code and operator settings. `TrustedRules` is branded with a
// non-exported symbol, so nothing outside this module can build one: a Turn,
// a memory value, a tool result or a plain string does not type-check as one.
import { createHash } from 'node:crypto';

declare const trustedRulesBrand: unique symbol;

/**
 * The fixed rules a model is given ahead of any content. The only producer is
 * a `RulesProvider` made by `createRulesProvider`; its inputs are shipped code
 * and the operator's settings, never text from the other party, memory or a
 * tool.
 */
export interface TrustedRules {
  readonly text: string;
  readonly [trustedRulesBrand]: true;
}

/** Where trusted rules come from: the rules shipped in code, then the operator's own rules from settings. */
export interface RulesSource {
  /** The rules shipped with the code. */
  shipped: string;
  /** The operator's additions from settings (f5-safety-settings fills these). */
  operator?: readonly string[];
}

/** The only producer of `TrustedRules`. */
export interface RulesProvider {
  rules(): TrustedRules;
}

/**
 * Builds a `RulesProvider` from shipped code and operator settings. Call it
 * only with those two sources; text from a turn, memory or a tool is data and
 * belongs in `ModelInput.context` instead.
 */
export function createRulesProvider(source: RulesSource): RulesProvider {
  const operator = source.operator ?? [];
  if (typeof source.shipped !== 'string' || !operator.every((entry) => typeof entry === 'string')) {
    throw new TypeError('trusted rules are built from strings in shipped code and operator settings only');
  }
  const text = [source.shipped, ...operator].join('\n\n');
  const rules = Object.freeze({ text }) as TrustedRules;
  return Object.freeze({ rules: () => rules });
}

/** SHA-256 of the rules text, hex. Results of an adversarial run are stored with it, so a rules change triggers a rerun. */
export function rulesHash(rules: TrustedRules): string {
  return createHash('sha256').update(rules.text, 'utf8').digest('hex');
}
