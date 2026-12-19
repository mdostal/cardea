// Shared fixtures for the calendar policy tests (S13.5). Every firm, address and link is invented.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type CalendarPolicy, parseCalendarPolicy } from '../../src/policy/index.js';

/** The example file in the repository, as the operator would copy it. */
export const EXAMPLE_FILE = fileURLToPath(
  new URL('../../../../examples/calendar-policy.example.yaml', import.meta.url),
);
export const exampleYaml = (): string => readFileSync(EXAMPLE_FILE, 'utf8');

export const OUTSIDERS_LINK = 'https://book.example.com/meet';
export const CLIENTS_LINK = 'https://example.com/book/clients';
export const INSIDERS_LINK = 'https://example.com/book/internal';
export const INSIDERS_PROVIDER_LINK = 'https://cal.example.com/example-studio/internal';

/** The install's knowledge levels with the two the example tiers name. */
export const TIER_LEVELS = [
  { id: 'public', name: 'public', kind: 'sayable', per_contact: false },
  { id: 'role', name: 'role', kind: 'judgement', per_contact: true },
  { id: 'receptionist', name: 'receptionist', kind: 'judgement', per_contact: false },
  { id: 'private', name: 'private', kind: 'private', per_contact: false },
  { id: 'client', name: 'client', kind: 'judgement', per_contact: true },
  { id: 'insider', name: 'insider', kind: 'judgement', per_contact: true },
] as const;

export function examplePolicy(): CalendarPolicy {
  const parsed = parseCalendarPolicy(exampleYaml());
  if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
  return parsed.policy;
}

/** A known client of the receptionist, at an invented firm. */
export const CLIENT_ADDRESS = 'dana@northbridge-partners.example';
