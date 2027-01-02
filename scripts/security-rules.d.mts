export interface Rule {
  rule: string;
  about: string;
  pattern: RegExp;
  also?: RegExp;
  textOnly?: boolean;
  withBackslashes?: boolean;
}
export interface Finding {
  line: number;
  rule: string;
}
export const RULES: Rule[];
export const RULE_NAMES: string[];
export const SKIPPED: RegExp[];
export function findingsOf(text: string, rules?: Rule[]): Finding[];
export const GATE_RULES: Rule[];
export const GATE_RULE_NAMES: string[];
export const LISTABLE_RULE_NAMES: string[];
export function gateFindingsOf(text: string, rules?: Rule[], options?: { binary?: boolean }): Finding[];
