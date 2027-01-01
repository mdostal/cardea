// Whose conversations are on screen (s34, PANT-3817). The scope is a company and, in it, everyone, a group or one
// receptionist. It comes from the address, then from what this browser remembers, then it is everyone. It stands beside
// `useSelection`, which stays the one receptionist last worked with: Conversations follows the scope, every page not
// converted yet shows the one worked with. A separate Cardea is never part of a scope: nothing of it can be read here.

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { own } from '../api/place';
import { byOrganisation, type Receptionist, useReceptionists } from './receptionists';
import { useSelection } from './services';

/** The groups by job, in the order they are drawn. A group is a label: it changes no rule and no routing. */
export const GROUPS = [
  { id: 'front', name: 'Front desk' },
  { id: 'screeners', name: 'Screeners' },
  { id: 'sales', name: 'Sales' },
  { id: 'team', name: 'For your team' },
] as const;
export type GroupId = (typeof GROUPS)[number]['id'];

const JOBS: Readonly<Record<string, { group: GroupId; words: string }>> = {
  'external-receptionist': { group: 'front', words: 'front desk' },
  'general-screener': { group: 'screeners', words: 'screener' },
  sales: { group: 'sales', words: 'sales' },
  'internal-assistant': { group: 'team', words: 'team assistant' },
};

export function groupOf(one: Receptionist): GroupId {
  if (one.inside) return 'team';
  return JOBS[one.job ?? '']?.group ?? 'front';
}

/** The name in two lines: who answers and the job, or the operator's own name for it with the job under it. */
export function twoLines(one: Receptionist): { name: string; job: string } {
  const answers = one.assistant?.name ?? '';
  if (!one.named && answers !== '' && one.name.startsWith(`${answers}, `))
    return { name: answers, job: one.name.slice(answers.length + 2) };
  const job = JOBS[one.job ?? '']?.words ?? '';
  // An operator who wrote the job into the name does not read it twice.
  const said = job !== '' && one.name.toLowerCase().endsWith(`, ${job}`);
  return { name: said ? one.name.slice(0, -job.length - 2) : one.name, job };
}

export interface Company {
  /** Its part of the address. */
  key: string;
  name: string;
  receptionists: readonly Receptionist[];
}

export const EVERYONE = 'all';
const ALL_COMPANIES = '*';
const GROUP = 'g.';
export const groupWho = (id: GroupId) => `${GROUP}${id}`;

export function companiesOf(list: readonly Receptionist[]): Company[] {
  const taken = new Set<string>();
  return byOrganisation(list).map(({ name, receptionists }) => {
    const base =
      name
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '') || 'company';
    let key = base;
    for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
    taken.add(key);
    return { key, name, receptionists };
  });
}

/** What a page shows: the scope, the one worked with, or the whole Cardea whoever is chosen. */
export type PageKind = 'scoped' | 'one' | 'whole';
export function pageKind(location: string): PageKind {
  if (/^\/(calls|insights)(\/|$)/.test(location)) return 'scoped';
  return /^\/(roles|characters|assistants|numbers|devices|install)(\/|$)/.test(location) ? 'whole' : 'one';
}

/** A page of one record: choosing another receptionist there goes to the list it is in. */
export const RECORD_PAGE = /^(\/(?:calls|messages|meetings|inbox|live))\/([^/]+)/;

interface Remembered {
  co: string | null;
  who: Readonly<Record<string, string>>;
}

const KEPT = 'cardea.scope';

function recall(): Remembered {
  try {
    const value = JSON.parse(own.get(KEPT) ?? 'null') as Partial<Remembered> | null;
    const who = Object.entries(value?.who ?? {}).filter(([, one]) => typeof one === 'string');
    return { co: typeof value?.co === 'string' ? value.co : null, who: Object.fromEntries(who) };
  } catch {
    return { co: null, who: {} };
  }
}

interface Resolved {
  /** Null while every company is shown together, or before the list is known. */
  company: Company | null;
  who: string;
  chosen: readonly Receptionist[];
  /** The address names somebody who is not here (any more). */
  gone: boolean;
}

/** The address first, then what is remembered, then everyone; a company with one receptionist is that one. */
export function resolveScope(
  companies: readonly Company[],
  asked: { co: string | null; who: string | null },
  kept: Remembered,
  worked: string | null,
): Resolved {
  const holding = (slug: string | null) =>
    companies.find((one) => one.receptionists.some((receptionist) => receptionist.slug === slug));
  const co = asked.co ?? kept.co;
  const named = asked.who === null ? undefined : holding(asked.who);
  if (named === undefined && co === ALL_COMPANIES && companies.length > 1)
    return { company: null, who: EVERYONE, chosen: companies.flatMap((one) => one.receptionists), gone: false };
  const company = named ?? companies.find((one) => one.key === co) ?? holding(worked) ?? companies[0];
  if (company === undefined) return { company: null, who: EVERYONE, chosen: [], gone: false };
  const all = company.receptionists;
  const read = (who: string | undefined | null): readonly Receptionist[] =>
    who === EVERYONE
      ? all
      : who?.startsWith(GROUP)
        ? all.filter((one) => groupWho(groupOf(one)) === who)
        : all.filter((one) => one.slug === who);
  const only = all.length === 1 ? all[0]?.slug : undefined;
  const wanted = only ?? asked.who ?? kept.who[company.key] ?? EVERYONE;
  const chosen = read(wanted);
  const gone = asked.who !== null && asked.who !== EVERYONE && read(asked.who).length === 0;
  return chosen.length > 0 ? { company, who: wanted, chosen, gone } : { company, who: EVERYONE, chosen: all, gone };
}

export interface Scope extends Resolved {
  companies: readonly Company[];
  page: PageKind;
  /** Several receptionists in this Cardea; with one, nothing of all this is drawn. */
  several: boolean;
  /** In words: "Everyone at Example Studio", "Screeners at Example Studio", "Ada, screener". */
  name: string;
  /** The receptionist a page that is not converted yet shows. */
  worked: Receptionist | null;
  /** Conversations of `who`, or Insights when that page is open, with the filters now set there. */
  href(who: string, company?: Company | null): string;
  /** Conversations of `who` with these filters and no other: the ones behind a number of Insights. */
  listOf(who: string, filters: Readonly<Record<string, string>>): string;
  /** Conversations as they were last seen, for the way back from one of them. */
  back: string;
  /** Takes the choice where it belongs: into Conversations, or onto the page that shows one receptionist. */
  choose(who: string, company?: Company | null): void;
}

const at = (words: string, company: Company | null) => (company?.name ? `${words} at ${company.name}` : words);

function nameOfScope({ company, who, chosen }: Resolved): string {
  if (who === EVERYONE) return company === null ? 'Everyone in every company here' : at('Everyone', company);
  const group = GROUPS.find((one) => groupWho(one.id) === who);
  return group ? at(group.name, company) : (chosen[0]?.name ?? '');
}

const ScopeContext = createContext<Scope | null>(null);

export function ScopeProvider({ children }: { children: ReactNode }) {
  const { list } = useReceptionists();
  const { slug, select } = useSelection();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const [kept, setKept] = useState(recall);
  const page = pageKind(location);
  const onList = location === '/calls' || location === '/insights';
  const path = onList ? location : '/calls';
  const companies = useMemo(() => companiesOf(list ?? []), [list]);
  const several = (list?.length ?? 0) > 1;

  const resolved = useMemo(() => {
    const params = new URLSearchParams(onList ? search : '');
    return resolveScope(companies, { co: params.get('co'), who: params.get('who') }, kept, slug);
  }, [companies, onList, search, kept, slug]);
  const { company, who } = resolved;
  const worked = list?.find((one) => one.slug === slug) ?? null;

  const remember = useCallback((to: string, of: Company | null) => {
    setKept((old) => {
      const co = of?.key ?? ALL_COMPANIES;
      if (old.co === co && (of === null || old.who[co] === to)) return old;
      const next = { co, who: of === null ? old.who : { ...old.who, [co]: to } };
      try {
        own.set(KEPT, JSON.stringify(next));
      } catch {
        // Without storage a reload begins with everyone.
      }
      return next;
    });
  }, []);

  const href = useCallback(
    (to: string, of: Company | null = company) => {
      const params = new URLSearchParams(onList ? search : '');
      if (of?.key !== company?.key) params.delete('line');
      params.delete('co');
      if (companies.length > 1) params.set('co', of?.key ?? ALL_COMPANIES);
      params.set('who', to);
      return `${path}?${params}`;
    },
    [onList, path, search, company, companies],
  );
  const listOf = useCallback(
    (to: string, filters: Readonly<Record<string, string>>) => {
      const params = new URLSearchParams(filters);
      if (companies.length > 1) params.set('co', company?.key ?? ALL_COMPANIES);
      if (several) params.set('who', to);
      return params.size === 0 ? '/calls' : `/calls?${params}`;
    },
    [company, companies, several],
  );

  // The address says whose list it is, so it can be kept or sent on; a list opened without it gets it written in.
  const asked = new URLSearchParams(onList ? search : '');
  const written = asked.get('who') === who && (companies.length < 2 || asked.get('co') === (company?.key ?? '*'));
  const wanted = onList && several && !resolved.gone && !written ? href(who) : null;
  useEffect(() => {
    if (wanted !== null) navigate(wanted, { replace: true, state: window.history.state });
  }, [wanted, navigate]);

  // Looking at one receptionist's conversations is working with it.
  useEffect(() => {
    if (!onList || !several) return;
    remember(who, company);
    if (resolved.chosen[0]?.slug === who && who !== slug) select(who);
  }, [onList, several, who, company, resolved, slug, select, remember]);

  const back = useRef('/calls');
  if (location === '/calls') back.current = search ? `/calls?${search}` : '/calls';

  const choose = useCallback(
    (to: string, of: Company | null = company) => {
      const one = list?.some((receptionist) => receptionist.slug === to) === true;
      if (page !== 'one' || !one) return navigate(href(to, of));
      select(to);
      // Conversations opens on the company worked for last.
      if (of !== null && of.key !== kept.co) remember(kept.who[of.key] ?? EVERYONE, of);
      const section = RECORD_PAGE.exec(location)?.[1];
      if (section) navigate(section);
    },
    [company, list, page, navigate, href, select, kept, remember, location],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `back` follows the address the list is on.
  const value = useMemo<Scope>(
    () => ({
      ...resolved,
      companies,
      page,
      several,
      name: nameOfScope(resolved),
      worked,
      href,
      listOf,
      back: back.current,
      choose,
    }),
    [resolved, companies, page, several, worked, href, listOf, choose, onList, search],
  );
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

/** The scope; a screen drawn on its own (outside the app) has only the receptionist it was given. */
export function useScope(): Scope {
  const scope = useContext(ScopeContext);
  const { slug } = useSelection();
  return useMemo(() => {
    if (scope) return scope;
    const chosen: Receptionist[] = slug
      ? [{ slug, name: slug, named: false, organisation: '', job: null, inside: false, assistant: null }]
      : [];
    return {
      companies: [],
      company: null,
      who: slug ?? EVERYONE,
      chosen,
      gone: false,
      page: 'scoped',
      several: false,
      name: slug ?? '',
      worked: chosen[0] ?? null,
      href: () => '/calls',
      listOf: (_who, filters) => `/calls?${new URLSearchParams(filters)}`,
      back: '/calls',
      choose: () => {},
    };
  }, [scope, slug]);
}
