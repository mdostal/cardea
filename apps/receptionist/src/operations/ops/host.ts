import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { OVH, regions, serviceName } from '../../adapters/host/ovh-us.js';
import { rentSummary } from '../../where/rental.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

export { HOST_CAPABILITY } from '../../adapters/planned.js';

const surfaces = { cli: true, api: true, mcp: true };
const location = { provider: z.literal(OVH).default(OVH), region: z.enum(regions).default(regions[0]) };
const quoteInput = z.strictObject(location);
const offer = z.strictObject({
  ...location,
  plan: z.literal('VPS-2').default('VPS-2'),
  monthlyUsd: z.string().regex(/^\d{1,5}\.\d{2}$/),
});
const rentInput = offer.extend({ slug: slugField });
const rentOutput = z.strictObject({
  order: z.number(),
  service: serviceName.optional(),
  installed: z.boolean(),
  lines: z.array(z.string()),
});
const target = z.strictObject({ provider: location.provider, service: serviceName });
const inspection = z.strictObject({ service: serviceName, state: z.string() });
const releaseOutput = z.strictObject({ termination: z.enum(['requested', 'confirmed']), next: z.string() });
const tokenField = { name: 'ovhAccessToken', label: 'OVH US OAuth access token', required: true };
const protectedCall = {
  surfaces,
  scopes: ['admin'],
  class: 'approval_required',
  mutates: true,
  terminalSecrets: () => [tokenField],
  terminalHelp: () =>
    'Use a short-lived OVH US OAuth access token with permission for this operation. Cardea does not save it.',
} as const;

function provider(ctx: OperationContext) {
  const adapter = ctx.services.where?.host;
  if (!adapter) throw new OperationError('No host provider available.');
  return adapter;
}
function credential(ctx: OperationContext) {
  const token = ctx.secrets?.get(tokenField.name);
  if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt' || !token?.reveal().trim())
    throw new OperationError('Approve and enter the OVH US token at the terminal.');
  return token;
}
// Never return a provider response body or transport exception to a caller.
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError(
      'OVH US could not complete the request. Check the offer, permissions and order status before retrying.',
    );
  }
}
export const hostQuote: Operation<typeof quoteInput, typeof offer> = {
  name: 'host.quote',
  description: 'Show the current OVH US VPS-2 monthly price in USD.',
  input: quoteInput,
  output: offer,
  surfaces,
  scopes: ['read'],
  mutates: false,
  handler: (ctx, { region }) => call(async () => offer.parse(await provider(ctx).quote(region))),
};
export const hostRent: Operation<typeof rentInput, typeof rentOutput> = {
  ...protectedCall,
  name: 'host.rent',
  description: 'Rent a server at the quoted monthly price and install the receptionist over SSH.',
  slugArg: 'slug',
  input: rentInput,
  output: rentOutput,
  confirm: { required: () => true, scriptable: false, describe: rentSummary },
  async handler(ctx, input) {
    const token = credential(ctx);
    const adapter = provider(ctx);
    const where = ctx.services.where;
    if (!where) throw new OperationError('The SSH installer is unavailable.');
    const rows = await ctx.services.listReceptionists(ctx.home);
    if (!rows.some((row) => row.slug === input.slug && row.state !== 'removing'))
      throw new OperationError('Choose an existing receptionist before renting.');
    // Claim before spending. A concurrent approval or lost checkout response must never buy twice.
    if (ctx.approvalId) {
      const marker = join(ctx.home, `host-order-${encodeURIComponent(ctx.approvalId)}`);
      try {
        await writeFile(marker, 'attempted', { flag: 'wx', mode: 0o600 });
      } catch {
        throw new OperationError('Cannot claim this order. Check OVH orders before requesting another rental.');
      }
    }
    const order = await call(() => adapter.rent(input, token));
    const lines = [`OVH US order ${order.order}. Do not order again.`];
    let installed = false;
    if (order.service) {
      const host = `debian@${order.service}`;
      try {
        where.prepareServer?.(host);
        const moved = await where.move(ctx.home, { slug: input.slug, host });
        installed = moved.answering;
        lines.push(...moved.lines);
      } catch {
        lines.push(
          `Verify the server host key, install your SSH public key and prepare the runtime. Retry with cardea where move ${input.slug} --host ${host}`,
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
  confirm: { required: () => true, scriptable: false, describe: ({ service }) => `Inspect OVH US server ${service}.` },
  handler: (ctx, { service }) => call(() => provider(ctx).inspect(service, credential(ctx))),
};
export const hostRelease: Operation<typeof target, typeof releaseOutput> = {
  ...protectedCall,
  name: 'host.release',
  description: 'Request or confirm termination of an OVH US server.',
  input: target,
  output: releaseOutput,
  terminalSecrets: () => [
    tokenField,
    {
      name: 'terminationToken',
      label: 'Email confirmation token (leave blank to request termination)',
      required: false,
    },
  ],
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ service }) => `Terminate OVH US server ${service}. Data on this server will be lost.`,
  },
  async handler(ctx, { service }) {
    const termination = await call(() =>
      provider(ctx).release(service, credential(ctx), ctx.secrets?.get('terminationToken')),
    );
    return {
      termination,
      next:
        termination === 'confirmed'
          ? 'Check the termination date at OVH.'
          : `Check the administrator email and run cardea host release ${service} with the confirmation token.`,
    };
  },
};
