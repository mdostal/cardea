/**
 * What the operator UI calls each receptionist (PANT-3519). The company name is shown once above them, so each
 * receptionist goes by who answers and what it does ("Emily, screener"), or by the operator's own name for it.
 * The name is operator text for the operator only: callers never hear it and no model is given it.
 */

/** The job word for each role template, as it reads after the assistant's name. */
const JOB_WORDS: Readonly<Record<string, string>> = Object.freeze({
  'external-receptionist': 'front desk',
  'general-screener': 'screener',
  sales: 'sales',
  'internal-assistant': 'team assistant',
});

/** The slug endings setup gives extra roles (wizard/steps/roles.ts), for receptionists set up before jobs were kept. */
const JOB_BY_SUFFIX: Readonly<Record<string, string>> = Object.freeze({
  'front-desk': 'external-receptionist',
  screener: 'general-screener',
  sales: 'sales',
  team: 'internal-assistant',
});

/** Most characters a name the operator sets may have. */
export const RECEPTIONIST_NAME_MAX_LENGTH = 60;

export interface NameInput {
  slug: string;
  /** The company name. */
  brand: string;
  /** The operator's own name for it, if set. */
  label?: string | null;
  /** The role template it was set up for, if known. */
  job?: string | null;
  /** The name of its usual assistant, if it has one of its own (not the derived one named after the company). */
  assistant?: string | null;
}

export interface ReceptionistName {
  /** The text every list shows, unique within the install. */
  name: string;
  /** The role template, stored or read from the slug's ending; null when unknown. */
  job: string | null;
}

/** The role template a receptionist was set up for: the stored one, else the one its slug's ending names. */
export function jobOf(slug: string, stored?: string | null): string | null {
  if (stored != null && stored !== '') return stored;
  for (const [suffix, job] of Object.entries(JOB_BY_SUFFIX)) if (slug.endsWith(`-${suffix}`)) return job;
  return null;
}

/** The plain words for a role template, or undefined for one this list does not know. */
export const jobWords = (job: string | null): string | undefined => (job === null ? undefined : JOB_WORDS[job]);

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const key = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

function defaultName(one: NameInput, job: string | null): string {
  const who = (one.assistant ?? '').trim();
  const words = jobWords(job);
  if (who !== '' && key(who) !== key(one.brand) && words !== undefined) return `${who}, ${words}`;
  if (who !== '' && key(who) !== key(one.brand)) return who;
  if (words !== undefined) return capitalised(words);
  return one.slug;
}

/**
 * The name of every receptionist of one install, by slug. Two never read the same: on a clash the job is added,
 * then the short name.
 */
export function receptionistNames(all: readonly NameInput[]): Map<string, ReceptionistName> {
  const jobs = new Map(all.map((one) => [one.slug, jobOf(one.slug, one.job)]));
  const names = new Map(
    all.map((one) => {
      const label = (one.label ?? '').trim();
      return [one.slug, label !== '' ? label : defaultName(one, jobs.get(one.slug) ?? null)];
    }),
  );
  const clashing = (): Set<string> => {
    const count = new Map<string, number>();
    for (const name of names.values()) count.set(key(name), (count.get(key(name)) ?? 0) + 1);
    return new Set([...names].filter(([, name]) => (count.get(key(name)) ?? 0) > 1).map(([slug]) => slug));
  };
  for (const slug of clashing()) {
    const words = jobWords(jobs.get(slug) ?? null);
    const name = names.get(slug) ?? slug;
    if (words !== undefined && !key(name).includes(key(words))) names.set(slug, `${name}, ${words}`);
  }
  // Slugs are unique, so adding them settles every clash; an operator's name that copies another's can take a round more.
  for (let round = 0, left = clashing(); left.size > 0 && round < all.length; round++, left = clashing()) {
    for (const slug of left) {
      const name = names.get(slug) ?? slug;
      // One that already carries its own short name keeps it; the other side of the clash takes its own.
      if (key(name) !== key(slug) && !name.endsWith(` (${slug})`)) names.set(slug, `${name} (${slug})`);
    }
  }
  return new Map([...names].map(([slug, name]) => [slug, { name, job: jobs.get(slug) ?? null }]));
}
