// What the operator calls each receptionist (PANT-3519). The usual name is who answers and what it does, for example
// "Emily, screener"; the operator may give another. It is a label for the operator only: callers hear the assistant's
// name and the business name, and nothing that builds a prompt imports this file (test/assistants/names.test.ts).
import { z } from 'zod';
import { SETUP_HELPER_BRAND, SETUP_HELPER_SLUG } from '../setup-chat/helper.js';
import { type Assistant, ROLE_TEMPLATES, type RoleAudience, type RolePairing } from './model.js';

export const OPERATOR_NAME_MAX = 60;

/** One line of plain text; hidden characters are refused, or two names could look the same. */
export const operatorNameField = z
  .string()
  .trim()
  .max(OPERATOR_NAME_MAX, `the name is at most ${OPERATOR_NAME_MAX} characters`)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, 'the name must be one line of plain text');

export type JobId = (typeof ROLE_TEMPLATES)[number]['id'];

/** The end of a role's short name when it is not the main role of its setup run (wizard/steps/roles.ts). */
export const JOB_SUFFIX: Readonly<Record<JobId, string>> = Object.freeze({
  'external-receptionist': 'front-desk',
  'general-screener': 'screener',
  sales: 'sales',
  'internal-assistant': 'team',
});

const JOB_WORDS: Readonly<Record<JobId, string>> = Object.freeze({
  'external-receptionist': 'front desk',
  'general-screener': 'screener',
  sales: 'sales',
  'internal-assistant': 'team assistant',
});

/** What the registry holds for one receptionist's name. */
export interface NameRow {
  slug: string;
  operatorName: string | null;
  /** The role template it was made with; null for one made before it was stored. */
  job: string | null;
}

export interface ShownName {
  name: string;
  /** True when the operator gave the name; false for the usual one. */
  named: boolean;
}

/** The job stored, unless the role has since moved to the other side; else by its short name; else the front desk. */
export function jobOf(row: Pick<NameRow, 'slug' | 'job'>, audience: RoleAudience): JobId {
  const stored = ROLE_TEMPLATES.find((t) => t.id === row.job && t.audience === audience);
  if (stored !== undefined) return stored.id;
  if (audience === 'inside') return 'internal-assistant';
  const bySlug = ROLE_TEMPLATES.find((t) => t.audience === audience && row.slug.endsWith(`-${JOB_SUFFIX[t.id]}`));
  return bySlug?.id ?? 'external-receptionist';
}

/** How a name reads to a person: case, width and spacing do not tell two apart. */
const looksLike = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The name shown for each of `rows`, never the same twice. Names that clash get the job, and those that still do
 * get the short name. Only `rows` is compared, so a caller limited to some receptionists learns of no other.
 */
export function shownNames(
  rows: readonly NameRow[],
  state: { assistants: readonly Assistant[]; pairings: readonly RolePairing[] },
): Map<string, ShownName> {
  const all = rows.map((row) => {
    if (row.slug === SETUP_HELPER_SLUG) return { slug: row.slug, job: '', named: false, name: SETUP_HELPER_BRAND };
    const pairing = state.pairings.find((p) => p.role === row.slug);
    const job = JOB_WORDS[jobOf(row, pairing?.audience ?? 'outside')];
    const who = state.assistants.find((a) => a.slug === pairing?.defaultAssistant && !a.derived)?.name;
    // With no assistant it answers under the business name, which the app already shows above it.
    const usual = who === undefined ? `${job.charAt(0).toUpperCase()}${job.slice(1)}` : `${who}, ${job}`;
    return { slug: row.slug, job, named: row.operatorName !== null, name: row.operatorName ?? usual };
  });
  const tellApart = (longer: (one: (typeof all)[number]) => string) => {
    const seen = new Map<string, number>();
    for (const { name } of all) seen.set(looksLike(name), (seen.get(looksLike(name)) ?? 0) + 1);
    for (const one of all) if ((seen.get(looksLike(one.name)) ?? 0) > 1) one.name = longer(one);
  };
  tellApart(({ name, job }) => (looksLike(name).endsWith(job) ? name : `${name}, ${job}`));
  const withSlug = ({ name, slug }: { name: string; slug: string }) =>
    name.endsWith(`(${slug})`) ? name : `${name} (${slug})`;
  tellApart(withSlug);
  // A name the operator typed may already read like one of those: once more, and every short name is its own.
  tellApart(withSlug);
  return new Map(all.map(({ slug, name, named }) => [slug, { name, named }]));
}
