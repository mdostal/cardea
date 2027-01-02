import { randomBytes } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { DIGITALOCEAN, digitaloceanDescriptor, doRegion, doSize, dropletId } from '../../adapters/host/digitalocean.js';
import { code, HETZNER, hetznerDescriptor, resourceId } from '../../adapters/host/hetzner.js';
import {
  cubePlan,
  datacenterId,
  IONOS,
  ionosDescriptor,
  location as ionosLocation,
} from '../../adapters/host/ionos.js';
import { OVH, ovhDescriptor, ovhKeys, regions, serviceName } from '../../adapters/host/ovh-us.js';
import { instanceId, VULTR, vultrDescriptor, vultrPlan, vultrRegion } from '../../adapters/host/vultr.js';
import { OrderNotPlaced, TotalAboveApproved } from '../../contracts/host.js';
import { byHand, type ServerInstallKit } from '../../where/install-on-server.js';
import { MoveError } from '../../where/move.js';
import { GIVE_PUBLIC_KEY, isPublicKeyLine } from '../../where/operator-key.js';
import { rentSummary } from '../../where/rental.js';
import { guideLines } from '../../wizard/guide.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { webName } from './public-address.js';

export { HOST_CAPABILITY } from '../../adapters/planned.js';

/** OVH US (the default provider) is the one rental that installs and so needs a web name. */
export function rentNeedsAddress(input: { provider?: string }): boolean {
  return (input.provider ?? OVH) === OVH;
}

const surfaces = { cli: true, api: true, mcp: true };
const location = {
  provider: z.enum([OVH, HETZNER, IONOS, VULTR, DIGITALOCEAN]).default(OVH),
  region: z.union([z.enum(regions), code, ionosLocation, vultrRegion, doRegion]).default(regions[0]),
};
const quoteInput = z.strictObject(location);
const money = z.string().regex(/^\d{1,5}\.\d{2}$/);
const cents = (amount: string) => Math.round(Number(amount) * 100);
const offer = z.strictObject({
  ...location,
  plan: z.union([z.literal('VPS-2'), code, cubePlan, vultrPlan, doSize]).default('VPS-2'),
  monthlyUsd: money,
  taxUsd: money.optional(),
  totalUsd: money.optional(),
});
const quoteOutput = z.union([offer, z.strictObject({ offers: z.array(offer) })]);
const rentInput = offer
  .extend({
    slug: slugField,
    sshKey: resourceId.optional(),
    address: webName.optional(),
    // The operator's SSH public key line, for the providers that install one on the new server (D265).
    publicKey: z
      .string()
      .trim()
      .max(1024)
      .refine(isPublicKeyLine, 'Give one Ed25519 public key line (it starts with ssh-ed25519).')
      .optional(),
  })
  .refine(
    (v) =>
      v.provider === HETZNER
        ? v.sshKey !== undefined && code.safeParse(v.plan).success && code.safeParse(v.region).success
        : v.provider === IONOS
          ? v.sshKey === undefined && ionosLocation.safeParse(v.region).success && v.plan !== 'VPS-2'
          : v.provider === VULTR
            ? v.sshKey === undefined && vultrRegion.safeParse(v.region).success && vultrPlan.safeParse(v.plan).success
            : v.provider === DIGITALOCEAN
              ? v.sshKey === undefined && doRegion.safeParse(v.region).success && doSize.safeParse(v.plan).success
              : v.sshKey === undefined && v.plan === 'VPS-2' && z.enum(regions).safeParse(v.region).success,
    'Check provider, region, plan and SSH key ID.',
  )
  .refine((v) => [IONOS, VULTR, DIGITALOCEAN].includes(v.provider) || v.publicKey === undefined, {
    message: 'Only an IONOS, Vultr or DigitalOcean rental takes an SSH public key; Hetzner takes --ssh-id.',
    path: ['publicKey'],
  })
  .refine((v) => ![IONOS, VULTR, DIGITALOCEAN].includes(v.provider) || v.publicKey !== undefined, {
    message: GIVE_PUBLIC_KEY,
    path: ['publicKey'],
  })
  // Only OVH US is installed after the order, so only it needs the web name and is told a tax at checkout.
  .refine(
    (v) => v.provider === OVH || (v.address === undefined && v.taxUsd === undefined && v.totalUsd === undefined),
    {
      message: 'Only an OVH US rental takes a web name, a tax and a total.',
    },
  )
  .refine((v) => v.provider !== OVH || v.address !== undefined, {
    message: "Name the web address callers' phone company will use, like calls.example.org: --address <name>",
    path: ['address'],
  })
  .refine(
    (v) =>
      v.totalUsd === undefined
        ? v.taxUsd === undefined
        : cents(v.totalUsd) === cents(v.monthlyUsd) + cents(v.taxUsd ?? '0.00') ||
          (v.taxUsd === undefined && cents(v.totalUsd) >= cents(v.monthlyUsd)),
    { message: 'The total is the monthly price plus the tax.', path: ['totalUsd'] },
  );
const serviceId = z.union([serviceName, resourceId, datacenterId, instanceId, dropletId]);
const rentOutput = z.strictObject({
  order: z.number(),
  service: serviceId.optional(),
  installed: z.boolean(),
  lines: z.array(z.string()),
});
const target = z
  .strictObject({ provider: location.provider, service: serviceId })
  .refine((v) =>
    v.provider === HETZNER
      ? resourceId.safeParse(v.service).success
      : v.provider === IONOS
        ? datacenterId.safeParse(v.service).success
        : v.provider === VULTR
          ? instanceId.safeParse(v.service).success
          : v.provider === DIGITALOCEAN
            ? dropletId.safeParse(v.service).success
            : serviceName.safeParse(v.service).success,
  );
const inspection = z.strictObject({ service: serviceId, state: z.string() });
const releaseOutput = z.strictObject({ termination: z.enum(['requested', 'confirmed']), next: z.string() });
// The three values OVH's key page shows (PANT-3358).
const ovhFields = [
  { name: 'ovhApplicationKey', label: 'OVH application key', required: true },
  { name: 'ovhApplicationSecret', label: 'OVH application secret', required: true },
  { name: 'ovhConsumerKey', label: 'OVH consumer key', required: true },
];
const projectToken = { name: 'hetznerToken', label: 'Hetzner Cloud project token', required: true };
const ionosToken = { name: 'ionosToken', label: 'IONOS Cloud API token', required: true };
const vultrKey = { name: 'vultrApiKey', label: 'Vultr API key', required: true };
const doToken = { name: 'digitaloceanToken', label: 'DigitalOcean API token', required: true };
const fields = (provider: string) => (provider === OVH ? ovhFields : [field(provider)]);
function field(provider: string) {
  return provider === HETZNER
    ? projectToken
    : provider === IONOS
      ? ionosToken
      : provider === VULTR
        ? vultrKey
        : doToken;
}
function hostDescriptor(provider: string) {
  return provider === HETZNER
    ? hetznerDescriptor
    : provider === IONOS
      ? ionosDescriptor
      : provider === VULTR
        ? vultrDescriptor
        : provider === DIGITALOCEAN
          ? digitaloceanDescriptor
          : ovhDescriptor;
}
const protectedCall = {
  surfaces,
  scopes: ['admin'],
  class: 'approval_required',
  mutates: true,
  terminalSecrets: ({ provider }: { provider: string }) => fields(provider),
  terminalHelp: ({ provider }: { provider: string }) => guideLines(hostDescriptor(provider)).join('\n'),
} as const;

function adapterFor(ctx: OperationContext, provider: string) {
  const where = ctx.services.where;
  const adapter =
    provider === HETZNER
      ? where?.hetzner
      : provider === IONOS
        ? where?.ionos
        : provider === VULTR
          ? where?.vultr
          : provider === DIGITALOCEAN
            ? where?.digitalocean
            : where?.host;
  if (!adapter) throw new OperationError('No host provider available.');
  return adapter;
}
const TYPE_THE_KEYS = 'Approve and enter the provider token at the terminal.';
function credential(ctx: OperationContext, provider: string, approve = true) {
  const typed = fields(provider).map(({ name }) => ctx.secrets?.get(name)?.reveal() ?? '');
  if (typed.some((value) => value.trim() === '')) throw new OperationError(TYPE_THE_KEYS);
  const [first = '', second = '', third = ''] = typed;
  const token = provider === OVH ? Secret.of(ovhKeys(first, second, third)) : ctx.secrets?.get(field(provider).name);
  if (ctx.via !== 'cli' || (approve && ctx.confirmedVia !== 'prompt') || !token?.reveal().trim())
    throw new OperationError(TYPE_THE_KEYS);
  return token;
}
/**
 * Wrong, expired or under-permitted keys, or (to rent) no way to pay, found before anything is ordered or changed.
 * Run before an approval is used up, so the same approval works again once the keys or payment are fixed (PANT-3392).
 */
async function checked(ctx: OperationContext, provider: string, need: 'rent' | 'inspect' | 'release') {
  const token = credential(ctx, provider);
  await call(async () => adapterFor(ctx, provider).check?.(need, token));
  return token;
}
// Never return a provider response body or transport exception to a caller.
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OperationError) throw error;
    // Cardea's own sentence naming the step to redo, never the provider's words.
    if (error instanceof OrderNotPlaced && error.tell !== undefined)
      throw new OperationError(`Nothing was ordered or changed. ${error.tell}`);
    throw new OperationError(
      'The provider could not complete the request. Check the offer, permissions and order status before retrying.',
    );
  }
}
// A rent order whose outcome is unknown: written before the provider is asked to buy, removed once it answers.
const PENDING = 'host-pending-';
const pendingRecord = z.strictObject({ label: z.string(), provider: z.string(), region: z.string(), plan: z.string() });
async function pendingOrders(home: string): Promise<z.infer<typeof pendingRecord>[]> {
  const names = await readdir(home).catch(() => [] as string[]);
  const orders = [];
  for (const name of names.filter((n) => n.startsWith(PENDING) && n.endsWith('.json')).sort()) {
    const read = pendingRecord.safeParse(
      await readFile(join(home, name), 'utf8')
        .then(JSON.parse)
        .catch(() => undefined),
    );
    if (read.success) orders.push(read.data);
  }
  return orders;
}
async function rentWarning(ctx: OperationContext): Promise<string> {
  const orders = await pendingOrders(ctx.home);
  if (orders.length === 0) return '';
  const list = orders.map((o) => `${o.label} (${o.provider} ${o.region} ${o.plan})`).join(', ');
  return `Warning: an earlier order has an unknown outcome: ${list}. Check the provider for it before renting again, then delete ${PENDING}<label>.json from the Cardea home.`;
}
function unknownOutcome(provider: string, label: string): string {
  if (provider === OVH)
    return `OVH US order ${label} has an unknown outcome. Check your OVH US orders for one placed now before renting again.`;
  const where =
    provider === HETZNER ? 'a Hetzner server' : provider === IONOS ? 'an IONOS data center' : 'a Vultr instance';
  return `Order ${label} has an unknown outcome. Look for ${where} named ${label} before renting again.`;
}
/** OVH told the tax only at checkout: what it asks, and the command that orders at that total (PANT-3688). */
function aboveApproved(
  input: z.infer<typeof rentInput>,
  { monthlyUsd, taxUsd, totalUsd }: TotalAboveApproved['checkout'],
): string {
  const again = [
    `cardea host rent ${input.slug} --region ${input.region} --monthly-usd ${monthlyUsd}`,
    `--tax-usd ${taxUsd} --total-usd ${totalUsd}`,
    ...(input.address ? [`--address ${input.address}`] : []),
  ].join(' ');
  return `Nothing was bought. OVH US asks USD ${monthlyUsd} a month before tax and USD ${taxUsd} tax: USD ${totalUsd} a month in all, more than you approved. To order at that total, run ${again}`;
}
export const hostQuote: Operation<typeof quoteInput, typeof quoteOutput> = {
  name: 'host.quote',
  description: 'Show current monthly server prices in USD.',
  input: quoteInput,
  output: quoteOutput,
  surfaces,
  scopes: ['read'],
  mutates: false,
  terminalSecrets: ({ provider }) => (provider === OVH || provider === VULTR ? [] : fields(provider)),
  handler: (ctx, { provider, region }) =>
    call(async () => {
      const adapter = adapterFor(ctx, provider);
      if (provider === OVH) return offer.parse(await adapter.quote(region));
      if (!adapter.list) throw new OperationError('No provider catalog available.');
      // Vultr shows its plans and prices without an account; Hetzner, IONOS and DigitalOcean only to the token's account.
      const token = provider === VULTR ? undefined : credential(ctx, provider, false);
      return quoteOutput.parse({ offers: await adapter.list(token) });
    }),
};
export const hostRent: Operation<typeof rentInput, typeof rentOutput> = {
  ...protectedCall,
  name: 'host.rent',
  description: 'Rent a server at the quoted monthly price for your receptionist.',
  slugArg: 'slug',
  input: rentInput,
  output: rentOutput,
  confirm: { required: () => true, scriptable: false, describe: rentSummary, preview: rentWarning },
  async handler(ctx, input) {
    const token = credential(ctx, input.provider);
    const adapter = adapterFor(ctx, input.provider);
    const where = ctx.services.where;
    if (!where) throw new OperationError('The SSH installer is unavailable.');
    const rows = await ctx.services.listReceptionists(ctx.home);
    if (!rows.some((row) => row.slug === input.slug && row.state !== 'removing'))
      throw new OperationError('Choose an existing receptionist before renting.');
    // Before the claim, so a key or payment problem leaves this approval to retry once it is fixed (PANT-3392).
    await checked(ctx, input.provider, 'rent');
    // The same for what the install takes from this machine: the server installer this release names, checked,
    // and the release the server would install (the newest published one, or an archive that was handed over):
    // not older than this Cardea, and with a signed archive. What can be known before the order is checked
    // before it (PANT-4975).
    let kit: ServerInstallKit | undefined;
    if (input.provider === OVH) {
      try {
        kit = await where.serverInstallKit(ctx.home);
      } catch (error) {
        if (error instanceof MoveError) throw new OperationError(`Nothing was ordered. ${error.message}`);
        throw error;
      }
    }
    // Claim before spending. A concurrent approval or lost checkout response must never buy twice.
    if (ctx.approvalId) {
      const marker = join(ctx.home, `host-order-${encodeURIComponent(ctx.approvalId)}`);
      try {
        await writeFile(marker, 'attempted', { flag: 'wx', mode: 0o600 });
      } catch {
        throw new OperationError('Cannot claim this order. Check provider orders before requesting another rental.');
      }
    }
    // Each order has its own name at the provider, so one whose answer is lost can be found there (PANT-3323).
    const label = `cardea-${input.slug}-${randomBytes(4).toString('hex')}`;
    const pending = join(ctx.home, `${PENDING}${label}.json`);
    const record = { label, provider: input.provider, region: input.region, plan: input.plan };
    await writeFile(pending, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    let order: Awaited<ReturnType<typeof adapter.rent>>;
    try {
      order = await adapter.rent({ ...input, label }, token);
    } catch (error) {
      // Never return a provider response body or transport exception to a caller.
      if (!(error instanceof OrderNotPlaced)) throw new OperationError(unknownOutcome(input.provider, label));
      await rm(pending, { force: true });
      if (error instanceof TotalAboveApproved) throw new OperationError(aboveApproved(input, error.checkout));
      throw new OperationError(
        error.tell !== undefined
          ? `Nothing was bought. ${error.tell}`
          : 'The provider did not take the order; nothing was bought. Check the offer and permissions before retrying.',
      );
    }
    await rm(pending, { force: true });
    if (input.provider === HETZNER)
      return {
        ...order,
        installed: false,
        lines: [
          `Hetzner server ${order.order}. Do not order again. Verify SSH access and prepare a non-root account with Podman, then run cardea where move ${input.slug} --host user@address.`,
        ],
      };
    if (input.provider === IONOS)
      return {
        ...order,
        installed: false,
        lines: [
          `IONOS data center ${order.service} on contract ${order.order}. Do not order again. Find the server address in the IONOS console, prepare a non-root account with Podman, then run cardea where move ${input.slug} --host user@address.`,
        ],
      };
    if (input.provider === VULTR)
      return {
        ...order,
        installed: false,
        lines: [
          `Vultr instance ${order.service}. Do not order again. When cardea host inspect ${order.service} --provider host.vultr shows running, find its address in the Vultr console, log in as root with your key, prepare a non-root account with Podman, then run cardea where move ${input.slug} --host user@address.`,
        ],
      };
    if (input.provider === DIGITALOCEAN)
      return {
        ...order,
        installed: false,
        lines: [
          `DigitalOcean Droplet ${order.service}. Do not order again. When cardea host inspect ${order.service} --provider host.digitalocean shows active, find its address in the DigitalOcean console, log in as root with your key, prepare a non-root account with Podman, then run cardea where move ${input.slug} --host user@address.`,
        ],
      };
    const lines = [`OVH US order ${order.order}. Do not order again.`];
    let installed = false;
    if (order.service) {
      const host = `debian@${order.service}`;
      // The refine makes an OVH rental name its web address.
      const address = input.address ?? '';
      try {
        const done = await where.installOnServer(ctx.home, {
          slug: input.slug,
          host,
          address,
          ...(kit ? { kit } : {}),
        });
        installed = done.answering;
        lines.push(...done.lines);
      } catch (error) {
        // A MoveError is Cardea's own sentence naming the step; anything else is not shown.
        lines.push(
          error instanceof MoveError
            ? `The server is rented but not installed: ${error.message}`
            : `The server is rented but not installed. ${byHand(host, address)}`,
        );
      }
    } else lines.push('Delivery pending. Check the order at OVH for the assigned service name.');
    return { ...order, installed, lines };
  },
};
export const hostInspect: Operation<typeof target, typeof inspection> = {
  ...protectedCall,
  name: 'host.inspect',
  description: 'Read the server state with a terminal token.',
  input: target,
  output: inspection,
  mutates: false,
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ service, provider }) => `Inspect ${provider} server ${service}.`,
  },
  handler: async (ctx, { service, provider }) => {
    const token = await checked(ctx, provider, 'inspect');
    return call(() => adapterFor(ctx, provider).inspect(service, token));
  },
};
export const hostRelease: Operation<typeof target, typeof releaseOutput> = {
  ...protectedCall,
  name: 'host.release',
  description: 'Request or confirm termination of a server.',
  input: target,
  output: releaseOutput,
  terminalSecrets: ({ provider }) =>
    provider !== OVH
      ? [field(provider)]
      : [
          ...ovhFields,
          {
            name: 'terminationToken',
            label: 'Email confirmation token (leave blank to request termination)',
            required: false,
          },
        ],
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ service, provider }) => `Terminate ${provider} server ${service}. Data on this server will be lost.`,
  },
  async handler(ctx, { service, provider }) {
    const token = await checked(ctx, provider, 'release');
    const termination = await call(() =>
      adapterFor(ctx, provider).release(service, token, ctx.secrets?.get('terminationToken')),
    );
    return {
      termination,
      next:
        provider === HETZNER
          ? 'Check deletion in the Hetzner console.'
          : provider === IONOS
            ? 'Check in the IONOS console that the data center is gone.'
            : provider === VULTR
              ? 'Check in the Vultr console that the instance is gone; billing stops then.'
              : provider === DIGITALOCEAN
                ? 'Check in the DigitalOcean console that the Droplet is gone; billing stops then.'
                : termination === 'confirmed'
                  ? 'Check the termination date at OVH.'
                  : `Check the administrator email and run cardea host release ${service} with the confirmation token.`,
    };
  },
};
