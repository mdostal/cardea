// IONOS has no ordering API for its monthly VPS line, so this adapter rents an IONOS Cloud Cube
// (Cloud API v6) in its own virtual data center and reads the price from the Billing API of the
// token's contract. Nothing is hard-coded: locations, templates, image and price are read per call.
// The service is the data center ID, so release deletes the server, its disk and its LAN together.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type HostAdapter, type Offer, OrderNotPlaced } from '../../contracts/host.js';
import { ionosGuide } from '../provider-guides.js';

export const IONOS = 'host.ionos';
export const location = z.string().regex(/^[a-z]{2}\/[a-z]{3}$/);
export const datacenterId = z.string().uuid();
export const cubePlan = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/);
const cloud = 'https://api.ionos.com/cloudapi/v6';
const billing = 'https://api.ionos.com/billing';
/** Hours in a billing month, as IONOS prices Cubes by the hour. */
const HOURS_PER_MONTH = 730;
/** The smallest Cube that holds a receptionist with a meeting browser. */
const MIN_CORES = 2;
const MIN_RAM_MB = 4096;
const list = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item).max(500) });
const contracts = list(z.object({ properties: z.object({ contractNumber: z.number().int().positive() }) }));
const locations = list(z.object({ id: z.string() }));
const templates = list(
  z.object({
    id: z.string().uuid(),
    properties: z.object({ name: cubePlan, cores: z.number(), ram: z.number() }),
  }),
);
const products = z.object({
  products: z
    .array(
      z.object({
        meterDesc: z.string(),
        deprecated: z.boolean().optional(),
        unit: z.string(),
        type: z.string(),
        unitCost: z.object({ quantity: z.string(), unit: z.string() }).nullable(),
      }),
    )
    .max(5000),
});
const images = list(
  z.object({
    id: z.string().uuid(),
    properties: z.object({
      location: z.string(),
      imageType: z.string(),
      public: z.boolean(),
      imageAliases: z.array(z.string()).optional(),
    }),
  }),
);
const created = z.object({ id: z.string().min(1).max(64) });
const servers = list(z.object({ properties: z.object({ vmState: z.string().regex(/^[A-Z_]+$/) }) }));

export interface IonosOptions {
  /** The operator's SSH public key, installed for root; defaults to id_ed25519.pub in their SSH directory. */
  publicKey?: () => Promise<string>;
  /** Waits between state checks; tests pass one that returns at once. */
  pause?: (ms: number) => Promise<void>;
}

const defaultKey = () => readFile(join(homedir(), '.ssh', 'id_ed25519.pub'), 'utf8');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function ionos(send: typeof fetch = fetch, options: IonosOptions = {}): HostAdapter {
  const pause = options.pause ?? sleep;
  async function request(url: string, token: Secret, method = 'GET', body?: object): Promise<unknown> {
    const response = await send(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.reveal()}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`IONOS request failed (HTTP ${response.status}).`);
    return response.status === 204 || method === 'DELETE' ? null : response.json();
  }
  async function catalog(token: Secret): Promise<Offer[]> {
    const [contract] = contracts.parse(await request(`${cloud}/contracts`, token)).items;
    if (!contract) throw new Error('The IONOS token has no contract.');
    const places = locations.parse(await request(`${cloud}/locations`, token)).items.map((l) => l.id);
    const sizes = templates
      .parse(await request(`${cloud}/templates?depth=1`, token))
      .items.filter((t) => t.properties.cores >= MIN_CORES && t.properties.ram >= MIN_RAM_MB);
    const rates = products
      .parse(await request(`${billing}/${contract.properties.contractNumber}/products`, token))
      .products.filter((p) => !p.deprecated && p.type === 'consumption' && p.unitCost?.unit === 'USD');
    const offers: Offer[] = [];
    for (const size of sizes) {
      const name = size.properties.name;
      // Assumption until the live check: the Cube's meter names its template and is priced per hour.
      const rate = rates.find((p) => p.meterDesc.toLowerCase().includes(name.toLowerCase()));
      const hourly = Number(rate?.unitCost?.quantity);
      if (!rate || !/^h/i.test(rate.unit) || !Number.isFinite(hourly) || hourly <= 0) continue;
      const monthlyUsd = (Math.round(hourly * HOURS_PER_MONTH * 100) / 100).toFixed(2);
      for (const region of places.filter((p) => location.safeParse(p).success))
        offers.push({ provider: IONOS, plan: name, region, monthlyUsd });
    }
    return offers;
  }
  async function quote(region: string, token?: Secret, plan?: string): Promise<Offer> {
    location.parse(region);
    if (!token) throw new Error('IONOS prices need the account token.');
    const offers = (await catalog(token)).filter((o) => o.region === region && (!plan || o.plan === plan));
    const cheapest = offers.sort((a, b) => Number(a.monthlyUsd) - Number(b.monthlyUsd))[0];
    if (!cheapest) throw new Error('IONOS has no matching Cube offer in this location.');
    return cheapest;
  }
  async function available(path: string, token: Secret): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (attempt) await pause(5000);
      const { metadata } = z
        .object({ metadata: z.object({ state: z.string() }) })
        .parse(await request(`${cloud}${path}`, token));
      if (metadata.state === 'AVAILABLE') return;
    }
    throw new Error('IONOS did not finish provisioning in time.');
  }
  return {
    list: catalog,
    quote,
    async rent(offer, token) {
      const current = await quote(offer.region, token, offer.plan);
      if (offer.provider !== IONOS || offer.monthlyUsd !== current.monthlyUsd)
        throw new OrderNotPlaced('Offer changed. Request a new quote.');
      const key = (await (options.publicKey ?? defaultKey)()).trim();
      if (!/^ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?$/.test(key))
        throw new OrderNotPlaced('No Ed25519 public key to install.');
      const [contract] = contracts.parse(await request(`${cloud}/contracts`, token)).items;
      const template = templates
        .parse(await request(`${cloud}/templates?depth=1`, token))
        .items.find((t) => t.properties.name === offer.plan);
      const image = images
        .parse(await request(`${cloud}/images?depth=1`, token))
        .items.find(
          (i) =>
            i.properties.public &&
            i.properties.imageType === 'HDD' &&
            i.properties.location === offer.region &&
            i.properties.imageAliases?.includes('debian:latest'),
        );
      if (!contract || !template || !image)
        throw new OrderNotPlaced('IONOS has no matching Cube template or Debian image.');
      const name = offer.label ?? `cardea-${offer.region.replace('/', '-')}`;
      const { id: datacenter } = created.parse(
        await request(`${cloud}/datacenters`, token, 'POST', { properties: { name, location: offer.region } }),
      );
      const dc = `/datacenters/${datacenterId.parse(datacenter)}`;
      await available(dc, token);
      const { id: lan } = created.parse(
        await request(`${cloud}${dc}/lans`, token, 'POST', { properties: { name: 'public', public: true } }),
      );
      await available(`${dc}/lans/${lan}`, token);
      await request(`${cloud}${dc}/servers`, token, 'POST', {
        properties: { name, type: 'CUBE', templateUuid: template.id },
        entities: {
          volumes: { items: [{ properties: { name: 'system', type: 'DAS', image: image.id, sshKeys: [key] } }] },
          nics: { items: [{ properties: { name: 'public', lan: Number(lan), dhcp: true } }] },
        },
      });
      // The data center is the bill and the handle: it is returned even if the server is still starting.
      return { order: contract.properties.contractNumber, service: datacenter };
    },
    async inspect(service, token) {
      const { items } = servers.parse(
        await request(`${cloud}/datacenters/${datacenterId.parse(service)}/servers?depth=1`, token),
      );
      return { service, state: items[0]?.properties.vmState.toLowerCase() ?? 'empty' };
    },
    async release(service, token) {
      await request(`${cloud}/datacenters/${datacenterId.parse(service)}`, token, 'DELETE');
      return 'confirmed';
    },
  };
}

export const ionosDescriptor: AdapterDescriptor<'host'> = {
  descriptorVersion: 1,
  id: IONOS,
  capability: 'host',
  title: 'IONOS',
  summary: 'Rent and release an IONOS Cloud Cube after terminal approval.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  guide: ionosGuide,
  wizardSteps: [
    {
      id: 'ionos',
      title: 'IONOS',
      help: 'Enter an IONOS Cloud API token at the terminal for each operation.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'IONOS uses a terminal token per operation. No saved credentials.' }];
  },
  async create() {
    return ionos();
  },
};
