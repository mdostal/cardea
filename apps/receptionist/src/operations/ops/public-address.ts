// The public https address (PANT-2886), on the CLI, the operator API and MCP alike (D27):
//
//   public_address.show   the address calls use, the DNS record to make and whether it answers (read)
//   public_address.set    names the address (D41: a person approves it; the signed-in browser may ask and approve)
//   public_address.fixed  a free address that stays the same, through Tailscale (D41, as set)
//   public_address.check  looks again and, once the approved address answers, takes it into use (write)
import { z } from 'zod';
import { originOf, PublicAddressError, type PublicAddressService } from '../../public-address/service.js';
import { OperationError } from '../registry.js';
import { type Operation, type OperationContext, surfaceOf } from '../types.js';

function publicAddress(ctx: OperationContext): PublicAddressService {
  if (ctx.services.publicAddress === undefined) {
    throw new OperationError('The public address is not available in this process.');
  }
  return ctx.services.publicAddress;
}

const none = z.strictObject({});
const output = z.strictObject({
  url: z.string().nullable(),
  wanted: z.string().nullable(),
  state: z.enum([
    'none',
    'link_removed',
    'open_link',
    'not_ready',
    'dns_missing',
    'dns_wrong',
    'no_answer',
    'wrong_service',
    'answers',
  ]),
  records: z.array(z.strictObject({ type: z.enum(['A', 'AAAA']), name: z.string(), value: z.string() })),
  found: z.array(z.string()),
  certificates: z.boolean(),
  link: z.string().optional(),
  lines: z.array(z.string()),
});

export const publicAddressShowOperation: Operation<typeof none, typeof output> = {
  name: 'public_address.show',
  description:
    'Show the public https address the phone company sends calls to, the DNS record it needs and whether it answers. It never serves the operator page.',
  input: none,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  handler: (ctx) => publicAddress(ctx).show(ctx.home),
};

/** A name callers' phone company reaches, typed as a person types it (calls.example.org). */
export const webName = z
  .string()
  .trim()
  .min(1, 'type the name, like calls.example.org')
  .max(300)
  .superRefine((value, ctx) => {
    try {
      originOf(value);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  });
const setInput = z.strictObject({ address: webName });

export const publicAddressSetOperation: Operation<typeof setInput, typeof output> = {
  name: 'public_address.set',
  description:
    'Name the public https address the phone company sends calls to, for example calls.example.org. Calls move to it only once it answers.',
  input: setInput,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ address }) =>
      `Have the phone company send calls to ${originOf(address)}, once it answers. Nothing but calls is served there.`,
    scriptable: false,
  },
  async handler(ctx, { address }) {
    try {
      return await publicAddress(ctx).set(ctx.home, address, surfaceOf(ctx));
    } catch (error) {
      if (error instanceof PublicAddressError) throw new OperationError(error.message);
      throw error;
    }
  },
};

export const publicAddressFixedOperation: Operation<typeof none, typeof output> = {
  name: 'public_address.fixed',
  description:
    'Use a free public https address that stays the same, with no domain of your own: Tailscale Funnel leads it to the calls and nothing else. May answer with a link to open once.',
  input: none,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: () =>
      'Publish the part of Cardea that takes calls on the internet, at a free Tailscale address of this computer, and have the phone company send calls there once it answers. Your own page is not on it.',
    scriptable: false,
  },
  handler: (ctx) => publicAddress(ctx).fixed(ctx.home, surfaceOf(ctx)),
};

export const publicAddressCheckOperation: Operation<typeof none, typeof output> = {
  name: 'public_address.check',
  description:
    'Check the DNS record and the https answer of the approved public address again, and use it for calls once it answers.',
  input: none,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  handler: (ctx) => publicAddress(ctx).check(ctx.home, surfaceOf(ctx)),
};

export const PUBLIC_ADDRESS_OPERATIONS = [
  publicAddressShowOperation,
  publicAddressSetOperation,
  publicAddressFixedOperation,
  publicAddressCheckOperation,
] as const;
