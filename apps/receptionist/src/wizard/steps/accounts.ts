// The wizard's `accounts` step for `internal-call-centre` receptionists (M5-T, plan 4.8).
// Collects the allowed account keys and minimum caller assurance floor, with plain-language
// explanations of `carrier_attested` and `verified`.
import type { Answers } from '@cardea/conversation';
import {
  ACCOUNT_ASSURANCES,
  type AccountAssurance,
  type AccountRules,
  type AccountRulesChange,
  accountKeysSchema,
  VERIFIED_FLOOR_NOTE,
} from '../../answers/account-rules.js';
import { listFrom } from '../../answers/rules.js';
import type { CoreWizardStep } from '../plan.js';

export const ACCOUNTS_SECTION = 'accounts';
export const ACCOUNTS_STEP_ID = 'accounts';

export const ACCOUNTS_MIN_ASSURANCE_KEY = 'accounts.min_assurance';
export const ACCOUNTS_KEYS_KEY = 'accounts.keys';

export interface AccountsAsk {
  rules?: AccountRules | undefined;
}

const fromText = (value: Answers[string]): unknown => listFrom(',')(typeof value === 'string' ? value : '');

export function accountsStep(ask?: AccountsAsk): CoreWizardStep {
  const kept = ask?.rules;
  return {
    id: ACCOUNTS_STEP_ID,
    title: 'Caller account records',
    help: [
      'An internal call centre can answer a caller from their own account records stored in the chosen memory adapter.',
      'When the phone company vouches for the number, it vouches for the calling number, not for who is holding the phone: list only keys you would give to anyone calling from that number.',
      VERIFIED_FLOOR_NOTE,
      'Load records with cardea memory account set or cardea memory account import.',
    ].join('\n'),
    fields: [
      {
        name: ACCOUNTS_MIN_ASSURANCE_KEY,
        label: 'Minimum caller assurance',
        kind: 'choice',
        required: true,
        choices: [...ACCOUNT_ASSURANCES],
        default: kept?.min_assurance ?? 'carrier_attested',
      },
      {
        name: ACCOUNTS_KEYS_KEY,
        label: 'Allowed account keys (comma-separated, up to 20, or none)',
        kind: 'text',
        required: false,
        default: kept && kept.keys.length > 0 ? kept.keys.join(', ') : 'none',
      },
    ],
    check(answers) {
      const keys = accountKeysSchema.safeParse(fromText(answers[ACCOUNTS_KEYS_KEY]));
      if (!keys.success) return `${ACCOUNTS_KEYS_KEY}: ${keys.error.issues[0]?.message ?? 'not valid'}.`;
      return undefined;
    },
  };
}

export function accountsChange(answers: Answers): AccountRulesChange | undefined {
  const rawAssurance = answers[ACCOUNTS_MIN_ASSURANCE_KEY];
  const rawKeys = answers[ACCOUNTS_KEYS_KEY];
  if (rawAssurance === undefined && rawKeys === undefined) return undefined;
  return {
    ...(typeof rawAssurance === 'string' && (ACCOUNT_ASSURANCES as readonly string[]).includes(rawAssurance)
      ? { min_assurance: rawAssurance as AccountAssurance }
      : {}),
    ...(rawKeys !== undefined ? { keys: fromText(rawKeys) as string[] } : {}),
  };
}
