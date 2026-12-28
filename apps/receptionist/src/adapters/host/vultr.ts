// Vultr (API v2) rents a cloud instance billed by the hour up to the plan's monthly price. Plans,
// regions, the Debian image and that monthly price are read from Vultr on every call, never hard-coded.
// Plans and regions are public, so a quote needs no token; renting, inspecting and releasing use the
// API key typed at the terminal (D45). The service is the instance ID; Vultr has no order number.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type HostAdapter, type Offer, OrderNotPlaced } from '../../contracts/host.js';
import { vultrGuide } from '../provider-guides.js';

export const VULTR = 'host.vultr';
export const vultrRegion = z.string().regex(/^[a-z]{3}$/);
export const vultrPlan = z.string().regex(/^v[a-z0-9]{1,5}-[a-z0-9-]{1,58}$/);
export const instanceId = z.string().uuid();
const api = 'https://api.vultr.com/v2';
/** Plan types that are shared or dedicated cloud compute, not GPU or bare metal. */
const PLAN_TYPES = ['vc2', 'vhf', 'vhp', 'voc'];
/** The smallest plan that holds a receptionist with a meeting browser. */
const MIN_CPUS = 2;
const MIN_RAM_MB = 4096;
/** Vultr pages its lists; more pages than this is not a catalog we trust. */
const MAX_PAGES = 10;
const meta = z.object({ meta: z.object({ links: z.object({ next: z.string().max(512).optional() }) }).optional() });
const plan = z.object({
  id: z.string(),
  type: z.string(),
  vcpu_count: z.number(),
  ram: z.number(),
  monthly_cost: z.number(),
  locations: z.array(z.string()).max(200),
});
const os = z.object({ id: z.number().int().positive(), name: z.string(), arch: z.string(), family: z.string() });
const sshKey = z.object({ id: z.string().uuid(), ssh_key: z.string() });
const instance = z.object({
  instance: z.object({
    id: instanceId,
    status: z.string().regex(/^[a-z_]+$/),
    power_status: z
      .string()
      .regex(/^[a-z_]*$/)
      .optional(),
  }),
});

export interface VultrOptions {
  /** The operator's SSH public key, installed for root; by default the Ed25519 one in the SSH folder of the home directory. */
  publicKey?: () => Promise<string>;
}

const defaultKey = () => readFile(join(homedir(), '.ssh', 'id_ed25519.pub'), 'utf8');

export function vultr(send: typeof fetch = fetch, options: VultrOptions = {}): HostAdapter {
  async function request(path: string, token?: Secret, method = 'GET', body?: object): Promise<unknown> {
    const response = await send(api + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token.reveal()}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`Vultr request failed (HTTP ${response.status}).`);
    return response.status === 204 || method === 'DELETE' ? null : response.json();
  }
  /** Every item of a paged list, following Vultr's cursor. */
  async function all<T extends z.ZodTypeAny>(
    path: string,
    key: string,
    item: T,
    token?: Secret,
  ): Promise<z.infer<T>[]> {
    const items: z.infer<T>[] = [];
    let cursor = '';
    for (let n = 0; n < MAX_PAGES; n++) {
      const query = `${path.includes('?') ? '&' : '?'}per_page=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const data = z.record(z.string(), z.unknown()).parse(await request(path + query, token));
      items.push(...z.array(item).max(500).parse(data[key]));
      cursor = meta.parse(data).meta?.links.next ?? '';
      if (!cursor) return items;
    }
    throw new Error('Vultr returned too many pages.');
  }
  async function catalog(): Promise<Offer[]> {
    const places = new Set(
      (await all('/regions', 'regions', z.object({ id: z.string() })))
        .map((r) => r.id)
        .filter((id) => vultrRegion.safeParse(id).success),
    );
    const offers: Offer[] = [];
    for (const p of await all('/plans?type=all', 'plans', plan)) {
      if (!PLAN_TYPES.includes(p.type) || p.vcpu_count < MIN_CPUS || p.ram < MIN_RAM_MB) continue;
      if (!vultrPlan.safeParse(p.id).success || !Number.isFinite(p.monthly_cost) || p.monthly_cost <= 0) continue;
      const monthlyUsd = p.monthly_cost.toFixed(2);
      if (!/^\d{1,5}\.\d{2}$/.test(monthlyUsd)) continue;
      for (const region of p.locations.filter((l) => places.has(l)))
        offers.push({ provider: VULTR, plan: p.id, region, monthlyUsd });
    }
    return offers;
  }
  async function quote(region: string, _token?: Secret, plan?: string): Promise<Offer> {
    vultrRegion.parse(region);
    const offers = (await catalog()).filter((o) => o.region === region && (!plan || o.plan === plan));
    const cheapest = offers.sort(
      (a, b) => Number(a.monthlyUsd) - Number(b.monthlyUsd) || a.plan.localeCompare(b.plan),
    )[0];
    if (!cheapest) throw new Error('Vultr has no matching plan in this region.');
    return cheapest;
  }
  /** The operator key's ID at Vultr, registering it once. */
  async function keyId(key: string, token: Secret): Promise<string> {
    const body = key.split(' ').slice(0, 2).join(' ');
    const known = (await all('/ssh-keys', 'ssh_keys', sshKey, token)).find(
      (k) => k.ssh_key.trim().split(' ').slice(0, 2).join(' ') === body,
    );
    if (known) return known.id;
    const { ssh_key } = z
      .object({ ssh_key: z.object({ id: z.string().uuid() }) })
      .parse(await request('/ssh-keys', token, 'POST', { name: 'cardea', ssh_key: key }));
    return ssh_key.id;
  }
  return {
    list: () => catalog(),
    quote,
    async rent(offer, token) {
      const current = await quote(offer.region, token, offer.plan);
      if (offer.provider !== VULTR || offer.monthlyUsd !== current.monthlyUsd)
        throw new OrderNotPlaced('Offer changed. Request a new quote.');
      const key = (await (options.publicKey ?? defaultKey)()).trim();
      if (!/^ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?$/.test(key))
        throw new OrderNotPlaced('No Ed25519 public key to install.');
      // The newest Debian Vultr offers, by its major version in the name ("Debian 13 x64 (trixie)").
      const debian = (await all('/os', 'os', os))
        .filter((o) => o.family === 'debian' && o.arch === 'x64')
        .map((o) => ({ id: o.id, version: Number(/^Debian (\d+) x64/.exec(o.name)?.[1] ?? 0) }))
        .filter((o) => o.version > 0)
        .sort((a, b) => b.version - a.version)[0];
      if (!debian) throw new OrderNotPlaced('Vultr has no Debian image.');
      const sshkey = await keyId(key, token);
      const label = offer.label ?? `cardea-${offer.region}`;
      const { instance: made } = instance.parse(
        await request('/instances', token, 'POST', {
          region: offer.region,
          plan: offer.plan,
          os_id: debian.id,
          label,
          hostname: label,
          sshkey_id: [sshkey],
          backups: 'disabled',
          enable_ipv6: true,
        }),
      );
      // Vultr has no order number; the instance ID is the bill and the handle.
      return { order: 0, service: made.id };
    },
    async inspect(service, token) {
      const { instance: seen } = instance.parse(await request(`/instances/${instanceId.parse(service)}`, token));
      return { service, state: seen.status === 'active' && seen.power_status ? seen.power_status : seen.status };
    },
    async release(service, token) {
      await request(`/instances/${instanceId.parse(service)}`, token, 'DELETE');
      return 'confirmed';
    },
  };
}

export const vultrDescriptor: AdapterDescriptor<'host'> = {
  descriptorVersion: 1,
  id: VULTR,
  capability: 'host',
  title: 'Vultr',
  summary: 'Rent and release a Vultr cloud instance after terminal approval.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  guide: vultrGuide,
  wizardSteps: [
    {
      id: 'vultr',
      title: 'Vultr',
      help: 'Enter a Vultr API key at the terminal for each rental, inspection or release.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'Vultr uses a terminal API key per operation. No saved credentials.' }];
  },
  async create() {
    return vultr();
  },
};
