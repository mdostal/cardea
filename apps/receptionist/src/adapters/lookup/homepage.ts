// `lookup.homepage` (s24-research, proposed D125 (5)): the default lookup. It reads one HTTPS homepage of the host
// through the booking brief's `publicCompany` (D109): no redirect is followed, nothing but the host goes out, and the
// page's own description is quoted with no model. A page that does not answer within 10 seconds is `failed`.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { type CompanyLookup, publicCompany } from '../../booking/brief.js';
import {
  LOOKUP_CAPABILITY,
  LOOKUP_DESCRIPTION_CHARS,
  LOOKUP_HOMEPAGE_ID,
  LOOKUP_TIMEOUT_MS,
  type Lookup,
  type LookupResult,
} from '../../contracts/lookup.js';
import { plainLine } from '../../knowledge/page-lines.js';

/** A lookup through `company` (the brief's homepage reader by default; tests hand a fake fetcher to it). */
export function homepageLookup(company: CompanyLookup = publicCompany, timeoutMs = LOOKUP_TIMEOUT_MS): Lookup {
  return {
    async homepage(host): Promise<LookupResult> {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), timeoutMs);
        timer.unref?.();
      });
      try {
        const found = await Promise.race([company.description(host), late]);
        if (found === 'late') return { kind: 'failed' };
        const description = found === undefined ? '' : plainLine(found).slice(0, LOOKUP_DESCRIPTION_CHARS).trim();
        return description === '' ? { kind: 'nothing' } : { kind: 'found', description, source: `https://${host}/` };
      } catch {
        return { kind: 'failed' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export const lookupHomepage: AdapterDescriptor<typeof LOOKUP_CAPABILITY> = {
  descriptorVersion: 1,
  id: LOOKUP_HOMEPAGE_ID,
  capability: LOOKUP_CAPABILITY,
  title: 'Company homepage',
  summary:
    'On your press, reads the homepage of a company named in a meeting and shows its own description, quoted, with the page it came from. Only the site name leaves Cardea.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'lookup-homepage',
      title: 'Look-ups',
      help: 'When you press Look up on the call screen, Cardea reads that company’s homepage and quotes its description. Only the site name is sent, never what was said.',
      fields: [],
    },
  ],
  async doctor() {
    return [
      {
        level: 'ok',
        message: 'lookup.homepage: one HTTPS homepage per press, no redirects, no model. Not proven live.',
      },
    ];
  },
  async create() {
    return homepageLookup();
  },
};
