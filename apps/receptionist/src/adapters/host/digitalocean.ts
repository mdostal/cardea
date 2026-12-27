// DigitalOcean (API v2) rents a Droplet billed by the hour up to the size's monthly price. Sizes,
// regions, the Debian image and that monthly price are read from DigitalOcean on every call, never
// hard-coded. DigitalOcean shows sizes and prices only to an account, so every call, the quote
// included, uses the API token typed at the terminal (D45). The service is the Droplet ID; DigitalOcean
// has no order number.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import type { HostAdapter, Offer } from '../../contracts/host.js';
import { digitaloceanGuide } from '../provider-guides.js';

export const DIGITALOCEAN = 'host.digitalocean';
export const doRegion = z.string().regex(/^[a-z]{3}\d$/);
export const doSize = z.string().regex(/^[a-z]{1,3}-[a-z0-9-]{1,60}$/);
export const dropletId = z.string().regex(/^[1-9]\d{0,14}$/);
const api = 'https://api.digitalocean.com/v2';
/** The smallest size that holds a receptionist with a meeting browser. */
const MIN_CPUS = 2;
const MIN_MEMORY_MB = 4096;
/** DigitalOcean pages its lists; more pages than this is not a catalog we trust. */
const MAX_PAGES = 10;
const PER_PAGE = 200;
const links = z.object({ links: z.object({ pages: z.object({ next: z.string().max(512).optional() }).optional() }) });
const size = z.object({
  slug: z.string(),
  vcpus: z.number(),
  memory: z.number(),
  price_monthly: z.number(),
  available: z.boolean(),
  regions: z.array(z.string()).max(200),
});
const region = z.object({ slug: z.string(), available: z.boolean() });
const image = z.object({ id: z.number().int().positive(), slug: z.string().nullable(), distribution: z.string() });
const sshKey = z.object({ id: z.number().int().positive(), public_key: z.string() });
const droplet = z.object({
  droplet: z.object({ id: z.number().int().positive(), status: z.string().regex(/^[a-z_]+$/) }),
});

export interface DigitalOceanOptions {
  /** The operator's SSH public key, installed for root; by default the Ed25519 one in the SSH folder of the home directory. */
  publicKey?: () => Promise<string>;
}

const defaultKey = () => readFile(join(homedir(), '.ssh', 'id_ed25519.pub'), 'utf8');

export function digitalocean(send: typeof fetch = fetch, options: DigitalOceanOptions = {}): HostAdapter {
  async function request(path: string, token?: Secret, method = 'GET', body?: object): Promise<unknown> {
    if (!token?.reveal().trim()) throw new Error('DigitalOcean needs an API token.');
    const response = await send(api + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.reveal()}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`DigitalOcean request failed (HTTP ${response.status}).`);
    return response.status === 204 || method === 'DELETE' ? null : response.json();
  }
  /** Every item of a paged list, page by page. */
  async function all<T extends z.ZodTypeAny>(
    path: string,
    key: string,
    item: T,
    token?: Secret,
  ): Promise<z.infer<T>[]> {
    const items: z.infer<T>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const query = `${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`;
      const data = z.record(z.string(), z.unknown()).parse(await request(path + query, token));
      items.push(...z.array(item).max(PER_PAGE).parse(data[key]));
      if (!links.parse(data).links.pages?.next) return items;
    }
    throw new Error('DigitalOcean returned too many pages.');
  }
  async function catalog(token?: Secret): Promise<Offer[]> {
    const places = new Set(
      (await all('/regions', 'regions', region, token))
        .filter((r) => r.available && doRegion.safeParse(r.slug).success)
        .map((r) => r.slug),
    );
    const offers: Offer[] = [];
    for (const s of await all('/sizes', 'sizes', size, token)) {
      if (!s.available || s.vcpus < MIN_CPUS || s.memory < MIN_MEMORY_MB) continue;
      // GPU Droplets ("gpu-…") are billed and imaged differently; they are not offered.
      if (s.slug.startsWith('gpu-')) continue;
      if (!doSize.safeParse(s.slug).success || !Number.isFinite(s.price_monthly) || s.price_monthly <= 0) continue;
      const monthlyUsd = s.price_monthly.toFixed(2);
      if (!/^\d{1,5}\.\d{2}$/.test(monthlyUsd)) continue;
      for (const r of s.regions.filter((r) => places.has(r)))
        offers.push({ provider: DIGITALOCEAN, plan: s.slug, region: r, monthlyUsd });
    }
    return offers;
  }
  async function quote(where: string, token?: Secret, plan?: string): Promise<Offer> {
    doRegion.parse(where);
    const offers = (await catalog(token)).filter((o) => o.region === where && (!plan || o.plan === plan));
    const cheapest = offers.sort(
      (a, b) => Number(a.monthlyUsd) - Number(b.monthlyUsd) || a.plan.localeCompare(b.plan),
    )[0];
    if (!cheapest) throw new Error('DigitalOcean has no matching size in this region.');
    return cheapest;
  }
  /** The operator key's ID at DigitalOcean, registering it once. */
  async function keyId(key: string, token: Secret): Promise<number> {
    const body = key.split(' ').slice(0, 2).join(' ');
    const known = (await all('/account/keys', 'ssh_keys', sshKey, token)).find(
      (k) => k.public_key.trim().split(' ').slice(0, 2).join(' ') === body,
    );
    if (known) return known.id;
    const { ssh_key } = z
      .object({ ssh_key: z.object({ id: z.number().int().positive() }) })
      .parse(await request('/account/keys', token, 'POST', { name: 'cardea', public_key: key }));
    return ssh_key.id;
  }
  return {
    list: (token) => catalog(token),
    quote,
    async rent(offer, token) {
      const current = await quote(offer.region, token, offer.plan);
      if (offer.provider !== DIGITALOCEAN || offer.monthlyUsd !== current.monthlyUsd)
        throw new Error('Offer changed. Request a new quote.');
      const key = (await (options.publicKey ?? defaultKey)()).trim();
      if (!/^ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?$/.test(key)) throw new Error('No Ed25519 public key to install.');
      // The newest Debian DigitalOcean offers in this region, by the major version in its slug ("debian-13-x64").
      const debian = (
        await all('/images?type=distribution', 'images', image.extend({ regions: z.array(z.string()) }), token)
      )
        .filter((i) => i.distribution === 'Debian' && i.regions.includes(offer.region))
        .map((i) => ({ slug: i.slug, version: Number(/^debian-(\d+)-x64$/.exec(i.slug ?? '')?.[1] ?? 0) }))
        .filter((i) => i.version > 0)
        .sort((a, b) => b.version - a.version)[0];
      if (!debian?.slug) throw new Error('DigitalOcean has no Debian image in this region.');
      const sshkey = await keyId(key, token);
      const name = `cardea-${offer.region}`;
      const { droplet: made } = droplet.parse(
        await request('/droplets', token, 'POST', {
          name,
          region: offer.region,
          size: offer.plan,
          image: debian.slug,
          ssh_keys: [sshkey],
          backups: false,
          ipv6: true,
          tags: ['cardea'],
        }),
      );
      // DigitalOcean has no order number; the Droplet ID is the bill and the handle.
      return { order: 0, service: String(made.id) };
    },
    async inspect(service, token) {
      const { droplet: seen } = droplet.parse(await request(`/droplets/${dropletId.parse(service)}`, token));
      return { service, state: seen.status };
    },
    async release(service, token) {
      await request(`/droplets/${dropletId.parse(service)}`, token, 'DELETE');
      return 'confirmed';
    },
  };
}

export const digitaloceanDescriptor: AdapterDescriptor<'host'> = {
  descriptorVersion: 1,
  id: DIGITALOCEAN,
  capability: 'host',
  title: 'DigitalOcean',
  summary: 'Rent and release a DigitalOcean Droplet after terminal approval.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  guide: digitaloceanGuide,
  wizardSteps: [
    {
      id: 'digitalocean',
      title: 'DigitalOcean',
      help: 'Enter a DigitalOcean API token at the terminal for each quote, rental, inspection or release.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'DigitalOcean uses a terminal API token per operation. No saved credentials.' }];
  },
  async create() {
    return digitalocean();
  },
};
