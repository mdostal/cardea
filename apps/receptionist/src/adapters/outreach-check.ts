import type { AdapterDescriptor, AdapterGuide, Secret } from '@cardea/conversation';
import { z } from 'zod';
import type { OutreachCheck } from '../contracts/outreach.js';
import { heyreachGuide, instantlyGuide, outreachBothGuide } from './provider-guides.js';

const providers = {
  instantly: {
    title: 'Instantly',
    help: 'In Instantly open Settings → Integrations → API keys. Create a v2 key with leads:read.',
    name: 'INSTANTLY_KEY',
  },
  heyreach: {
    title: 'HeyReach',
    help: 'In HeyReach open Integrations → HeyReach API and copy your API key.',
    name: 'HEYREACH_KEY',
  },
};
type Provider = keyof typeof providers;

async function lookup(provider: Provider, key: Secret, person: string, signal: AbortSignal) {
  const profile = person.startsWith('https://');
  const instantly = provider === 'instantly';
  // A profile alone cannot establish absence in an email campaign.
  if (instantly && profile) return 'unknown';
  const response = await fetch(
    instantly
      ? 'https://api.instantly.ai/api/v2/leads/list'
      : 'https://api.heyreach.io/api/public/campaign/GetCampaignsForLead',
    {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(instantly ? { Authorization: 'Bearer ' + key.reveal() } : { 'X-API-KEY': key.reveal() }),
      },
      body: JSON.stringify(
        instantly
          ? { contacts: [person], in_campaign: true, limit: 1 }
          : { [profile ? 'profileUrl' : 'email']: person, offset: 0, limit: 1 },
      ),
    },
  );
  if (response.status !== 200) return 'unknown';
  const data: unknown = await response.json();
  if (!instantly) {
    const { items, totalCount } = z
      .object({ items: z.array(z.object({})), totalCount: z.int().nonnegative() })
      .parse(data);
    return totalCount || items.length ? 'campaign' : 'clear';
  }
  // Only a complete empty result proves absence for this exact address.
  const { items, next_starting_after: next } = z
    .object({ items: z.array(z.object({ email: z.email() })), next_starting_after: z.string().nullish() })
    .parse(data);
  if (items.some((row) => row.email.toLowerCase() === person)) return 'campaign';
  return next || items.length ? 'unknown' : 'clear';
}

export function outreachCheck(keys: readonly [Provider, Secret][], timeout = 4000): OutreachCheck {
  // Each resolved adapter has its own receptionist and credentials.
  const cache = new Map<string, { until: number; result: 'campaign' | 'clear' }>();
  return {
    async check(person) {
      const cached = cache.get(person);
      if (cached && cached.until > Date.now()) return cached.result;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const results = await Promise.race([
          Promise.all(keys.map(([provider, key]) => lookup(provider, key, person, controller.signal))),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), timeout);
          }),
        ]);
        if (!results?.length) return 'unknown';
        const result = results.includes('campaign') ? 'campaign' : results.includes('unknown') ? 'unknown' : 'clear';
        if (result !== 'unknown') {
          if (cache.size >= 1024) cache.clear();
          cache.set(person, { until: Date.now() + 180000, result });
        }
        return result;
      } catch {
        return 'unknown';
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
  };
}

const OUTREACH_GUIDES: Readonly<Record<string, AdapterGuide>> = {
  instantly: instantlyGuide,
  heyreach: heyreachGuide,
  both: outreachBothGuide,
};

function descriptor(id: string, selected: Provider[]): AdapterDescriptor<'outreach_check'> {
  const tools = selected.map((p) => providers[p]);
  return {
    id: `outreach_check.${id}`,
    capability: 'outreach_check',
    descriptorVersion: 1,
    firstParty: true,
    title: tools.map((t) => t.title).join(' + '),
    summary: 'Read campaign membership before drafting. An inconclusive check stops the reply.',
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    guide: OUTREACH_GUIDES[id],
    secrets: tools.map((t) => ({
      name: t.name,
      purpose: 'Read ' + t.title + ' campaigns',
      required: true,
      receptionistOnly: true,
    })),
    wizardSteps: tools.map((t) => ({
      id: t.name.toLowerCase(),
      title: t.title + ' API key',
      help: t.help + ' Use read-only access where available. Only the sender address or profile is looked up.',
      fields: [{ name: t.name, label: t.title + ' API key', kind: 'secret', required: true }],
    })),
    async doctor(ctx) {
      const ready = (await Promise.all(tools.map((t) => ctx.hasSecret(t.name)))).every(Boolean);
      return ready
        ? [{ level: 'ok', message: 'Outreach keys present.' }]
        : [{ level: 'fail', message: 'Missing outreach key.', fix: 'Run the outreach_check settings wizard.' }];
    },
    async create(scope) {
      const keys: [Provider, Secret][] = [];
      for (const p of selected) {
        const key = await scope.secrets.get(providers[p].name);
        if (!key) throw new Error('Missing outreach key');
        keys.push([p, key]);
      }
      return outreachCheck(keys);
    },
  };
}
export const instantly = descriptor('instantly', ['instantly']);
export const heyreach = descriptor('heyreach', ['heyreach']);
export const bothOutreach = descriptor('both', ['instantly', 'heyreach']);
