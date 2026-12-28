// Per-caller account answers provider for `internal-call-centre` receptionists (M5-T, plan 4.8).
// Reads only the keys listed in `response_rules.accounts.keys` for the contact on the line, using
// the contact id and assurance from the channel adapter only (never from caller text).
// Below `min_assurance`, adds a `system_notice` part stating the caller is not verified and account
// details must not be discussed.
import { type ContactRef, type ContentPart, memoryPart } from '@cardea/conversation';
import type { MemoryCapability } from '../calls/memory-seam.js';
import { type AccountAssurance, type AccountRules, accountRulesOf } from './account-rules.js';

type ContactAssurance = ContactRef['assurance'];

/** Maximum characters per rendered account value. */
export const ACCOUNT_VALUE_MAX_CHARS = 200;
/** Maximum total characters for the account information memory part. */
export const ACCOUNTS_MAX_CHARS = 2000;

export const ACCOUNT_PART_HEADER = 'account information for this caller';
export const UNVERIFIED_ACCOUNT_NOTICE =
  'Caller is not verified at the required assurance level: account details must not be discussed on this call. Offer to take a message instead.';

const ASSURANCE_RANK: Readonly<Record<ContactAssurance, number>> = Object.freeze({
  claimed: 0,
  carrier_attested: 1,
  verified: 2,
});

/** True when `actual` assurance meets or exceeds the configured `floor`. */
export function meetsAssurance(actual: ContactAssurance, floor: AccountAssurance): boolean {
  return ASSURANCE_RANK[actual] >= ASSURANCE_RANK[floor];
}

export interface AccountSettings {
  knowledge?: { levels: readonly string[] };
  type?: unknown;
  level?: unknown;
  response_rules?: unknown;
  persona?: unknown;
}

export interface AccountsProviderDeps {
  memory: Pick<MemoryCapability, 'get'>;
  settings(): Promise<AccountSettings>;
  /**
   * True for an inside role on a path not verified as inside (PANT-3339): it reads no account values, as an outside
   * persona does not.
   */
  outsideOnly?: boolean;
}

export interface AccountsProvider {
  /** True when the accounts block is configured and responding is enabled for this receptionist. */
  isActive(): Promise<boolean>;
  /**
   * Returns the account context parts for `contact` (from the channel adapter only):
   * - when assurance >= `min_assurance`: one `memory` part with allowed keys (if any exist)
   * - when assurance < `min_assurance`: one `system_notice` part forbidding account discussion
   * - when account answers are not active: empty array
   */
  contextFor(contact: ContactRef, protect?: (text: string) => void): Promise<readonly ContentPart[]>;
}

function activeAccountRules(settings: AccountSettings, outsideOnly = false): AccountRules | undefined {
  if (outsideOnly) return undefined;
  if (settings.knowledge && !settings.knowledge.levels.includes('role')) return undefined;
  // Account values are a contact's records, internal knowledge an outside persona never reads (PANT-3315, D58).
  if ((settings.persona as { audience?: unknown } | undefined)?.audience === 'outside') return undefined;
  if (settings.type !== 'internal-call-centre') return undefined;
  if (settings.level !== 'responding') return undefined;
  const rules = settings.response_rules;
  if (typeof rules !== 'object' || rules === null) return undefined;
  if ((rules as Record<string, unknown>).may_respond !== true) return undefined;
  const accounts = accountRulesOf(rules);
  return accounts === undefined || accounts.keys.length === 0 ? undefined : accounts;
}

function renderValue(value: unknown): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  const cleaned = (raw ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > ACCOUNT_VALUE_MAX_CHARS ? cleaned.slice(0, ACCOUNT_VALUE_MAX_CHARS) : cleaned;
}

export function createAccountsProvider(deps: AccountsProviderDeps): AccountsProvider {
  const stored = async (): Promise<AccountSettings> => {
    try {
      return await deps.settings();
    } catch {
      return {};
    }
  };

  return Object.freeze({
    async isActive(): Promise<boolean> {
      return activeAccountRules(await stored(), deps.outsideOnly) !== undefined;
    },

    async contextFor(contact: ContactRef, protect?: (text: string) => void): Promise<readonly ContentPart[]> {
      const settings = await stored();
      const rules = activeAccountRules(settings, deps.outsideOnly);
      if (rules === undefined) return [];

      if (!meetsAssurance(contact.assurance, rules.min_assurance)) {
        return [
          Object.freeze({
            type: 'text' as const,
            text: UNVERIFIED_ACCOUNT_NOTICE,
            origin: 'system_notice' as const,
          }),
        ];
      }

      const lines: string[] = [ACCOUNT_PART_HEADER];
      let total = ACCOUNT_PART_HEADER.length;

      for (const key of rules.keys) {
        const value = await deps.memory.get(key, { contact });
        if (value === undefined) continue;
        const rendered = renderValue(value);
        // Pre-D58 account rules explicitly authorise saying the listed fields to their
        // vouched owner. Once levels are assigned, role is judgement even for that owner.
        if (settings.knowledge !== undefined) {
          if (!protect) continue;
          protect(rendered);
        }
        const line = `${key}: ${rendered}`;
        if (total + 1 + line.length > ACCOUNTS_MAX_CHARS) {
          const remaining = ACCOUNTS_MAX_CHARS - total - 1;
          if (remaining > 0) {
            lines.push(line.slice(0, remaining));
          }
          break;
        }
        lines.push(line);
        total += 1 + line.length;
      }

      if (lines.length === 1) return [];
      return [memoryPart(lines.join('\n'))];
    },
  });
}
