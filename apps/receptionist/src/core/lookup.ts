// The receptionist's lookup adapter for the call screen (s24-research): the one chosen in the wizard or settings,
// and `lookup.homepage`, the default (proposed D125 (5)), when none is chosen. A chosen adapter that cannot start
// looks nothing up: its lookups `fail`, they never fall back to another adapter. `company` is how the default reads a
// homepage; tests hand it the fake fetcher.
import type { Resolver } from '@cardea/conversation';
import { homepageLookup } from '../adapters/lookup/homepage.js';
import type { CompanyLookup } from '../booking/brief.js';
import { LOOKUP_CAPABILITY, type Lookup } from '../contracts/lookup.js';

const NOT_CHOSEN = /: no adapter configured$/;

export async function lookupOf(
  resolver: Pick<Resolver, 'get'>,
  slug: string,
  company?: CompanyLookup,
): Promise<Lookup> {
  const resolved = await resolver.get(slug, LOOKUP_CAPABILITY);
  if (resolved.ok) return resolved.instance as Lookup;
  if (NOT_CHOSEN.test(resolved.reason)) return homepageLookup(company);
  return { homepage: async () => ({ kind: 'failed' }) };
}
