// The `response_rules.accounts` block (memory and rules plan 4.6, 4.8, 4.12): which account keys an
// `internal-call-centre` receptionist may read for the caller on the line, and the minimum contact
// assurance required. Pure: reads and writes nothing.
import { z } from 'zod';

export const ACCOUNTS_BLOCK = 'accounts';
export const ACCOUNTS_VERSION = 1;

/** Allowed minimum assurance floors for account answers. */
export const ACCOUNT_ASSURANCES = ['carrier_attested', 'verified'] as const;
export type AccountAssurance = (typeof ACCOUNT_ASSURANCES)[number];

/** Maximum number of allowed account keys in `response_rules.accounts.keys`. */
export const ACCOUNT_KEYS_MAX = 20;
/** Matches `MEMORY_KEY_MAX_CHARS` from the memory contract. */
export const ACCOUNT_KEY_MAX_CHARS = 256;

export const accountKeySchema = z
  .string()
  .trim()
  .min(1, `an account key must be 1 to ${ACCOUNT_KEY_MAX_CHARS} characters`)
  .max(ACCOUNT_KEY_MAX_CHARS, `an account key must be 1 to ${ACCOUNT_KEY_MAX_CHARS} characters`)
  .regex(/^[^\p{Cc},]*$/u, 'an account key must be one line of text with no ","');

export const accountKeysSchema = z
  .array(accountKeySchema)
  .max(ACCOUNT_KEYS_MAX, `accounts.keys holds at most ${ACCOUNT_KEYS_MAX} keys`)
  .refine((keys) => new Set(keys).size === keys.length, 'accounts.keys names each key once');

export const AccountRulesSchema = z.strictObject({
  version: z.literal(ACCOUNTS_VERSION),
  min_assurance: z.enum(ACCOUNT_ASSURANCES, {
    error: () => `min_assurance must be ${ACCOUNT_ASSURANCES.join(' or ')}`,
  }),
  keys: accountKeysSchema,
});
export type AccountRules = z.infer<typeof AccountRulesSchema>;

export const DEFAULT_ACCOUNT_RULES: AccountRules = Object.freeze({
  version: ACCOUNTS_VERSION,
  min_assurance: 'carrier_attested',
  keys: [],
});

/** The accounts block as stored, or undefined when absent or unreadable. */
export function accountRulesOf(responseRules: unknown): AccountRules | undefined {
  if (typeof responseRules !== 'object' || responseRules === null) return undefined;
  if (!Object.hasOwn(responseRules, ACCOUNTS_BLOCK)) return undefined;
  const parsed = AccountRulesSchema.safeParse((responseRules as Record<string, unknown>)[ACCOUNTS_BLOCK]);
  return parsed.success ? parsed.data : undefined;
}

export interface AccountRulesChange {
  min_assurance?: AccountAssurance | undefined;
  keys?: readonly string[] | undefined;
  key_add?: string | undefined;
  key_remove?: string | undefined;
}

/** The accounts block after applying `change`. */
export function changedAccountRules(before: AccountRules | undefined, change: AccountRulesChange): AccountRules {
  const base = before ?? DEFAULT_ACCOUNT_RULES;
  let keys = [...(change.keys ?? base.keys)];
  if (change.key_remove !== undefined) {
    keys = keys.filter((k) => k !== change.key_remove);
  }
  if (change.key_add !== undefined && !keys.includes(change.key_add)) {
    keys.push(change.key_add);
  }
  return {
    version: ACCOUNTS_VERSION,
    min_assurance: change.min_assurance ?? base.min_assurance,
    keys,
  };
}

/**
 * What `after` lets a caller hear that `before` did not, one line each; empty when it only narrows.
 * Creating the block, adding a key, and lowering `min_assurance` (`verified` -> `carrier_attested`)
 * are widening (approval-required, D41, plan section 4.12). Removing a key and raising the floor
 * are narrowing (confirmed).
 */
export function widenedAccounts(before: AccountRules | undefined, after: AccountRules): string[] {
  const lines: string[] = [];
  if (before === undefined) {
    const keys = after.keys.length === 0 ? 'no keys yet' : after.keys.join(', ');
    lines.push(`Caller account records may be read at ${after.min_assurance} assurance (${keys}).`);
    return lines;
  }
  if (before.min_assurance === 'verified' && after.min_assurance === 'carrier_attested') {
    lines.push('Minimum assurance lowered from verified to carrier_attested.');
  }
  const added = after.keys.filter((k) => !before.keys.includes(k));
  if (added.length > 0) {
    lines.push(`Account keys added: ${added.join(', ')}.`);
  }
  return lines;
}

/** Plain explanation when `min_assurance` is `verified`. */
export const VERIFIED_FLOOR_NOTE =
  'Account answers are off at min_assurance: verified because no channel can produce verified assurance yet.';
