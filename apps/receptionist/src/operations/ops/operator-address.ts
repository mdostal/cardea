// The operator address (s12-operator-address, D92), on the CLI, the operator API and MCP alike (D27):
//
//   operator_address.get  the trusted https address a phone reaches the operator listener on (read)
//   operator_address.set  chooses it: none, tailscale or own_url (D41: changing the adapter is approved
//                         by a person at the terminal; API and MCP only leave a pending approval)
import { z } from 'zod';
import {
  OPERATOR_ADDRESS_LABELS,
  OPERATOR_ADDRESS_PROVIDER_IDS,
  OperatorAddressError,
} from '../../operator-address/port.js';
import type { OperatorAddressService } from '../../operator-address/service.js';
import { readOnPage } from '../context.js';
import { OperationError } from '../registry.js';
import { type Operation, type OperationContext, surfaceOf } from '../types.js';

function operatorAddress(ctx: OperationContext): OperatorAddressService {
  if (ctx.services.operatorAddress === undefined) {
    throw new OperationError('The operator address is not available in this process.');
  }
  return ctx.services.operatorAddress;
}

const providerField = z.enum(OPERATOR_ADDRESS_PROVIDER_IDS);

const getInput = z.strictObject({});
const getOutput = z.strictObject({
  provider: providerField,
  url: z.string().nullable(),
  host: z.string().nullable(),
  /** Host names `CARDEA_UI_HOSTS` adds on top, as an override. */
  override_hosts: z.array(z.string()),
  /** Ways not built yet, shown greyed (D90). */
  planned: z.array(z.strictObject({ id: z.string(), label: z.string(), ticket: z.string() })),
});

export const operatorAddressGetOperation: Operation<typeof getInput, typeof getOutput> = {
  name: 'operator_address.get',
  description:
    'Show the trusted https address a phone reaches the operator UI on (none, tailscale or own_url); it is never public.',
  input: getInput,
  output: getOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const view = await operatorAddress(ctx).get(ctx.home);
    return {
      provider: view.provider,
      url: view.url ?? null,
      host: view.host ?? null,
      override_hosts: view.overrideHosts,
      planned: view.planned.map((p) => ({ id: p.id, label: p.label, ticket: p.ticket })),
    };
  },
};

const setInput = z.strictObject({
  provider: providerField,
  url: z.string().trim().min(1).optional(),
});
const setOutput = z.strictObject({
  provider: providerField,
  url: z.string().nullable(),
  lines: z.array(z.string()),
});

function setSummary(input: z.infer<typeof setInput>): string {
  const label = OPERATOR_ADDRESS_LABELS[input.provider];
  return input.provider === 'own_url' && input.url !== undefined
    ? `Open Cardea from your other devices at ${input.url}, after checking that the address leads here.`
    : input.provider === 'none'
      ? 'Open Cardea on this machine only, not from your other devices.'
      : `Open Cardea from your other devices through ${label}, after checking that it leads here.`;
}

export const operatorAddressSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'operator_address.set',
  description:
    'Choose the trusted https address a phone reaches the operator UI on: none (this machine only), tailscale (tailscale serve on your tailnet; Funnel is refused) or own_url (your own https address; refused when it resolves to a public IP). The address is checked with a one-time nonce before it is stored.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: { required: () => true, describe: setSummary, scriptable: false },
  async handler(ctx, input) {
    try {
      const outcome = await operatorAddress(ctx).set(
        ctx.home,
        { provider: input.provider, ...(input.url === undefined ? {} : { url: input.url }) },
        { via: surfaceOf(ctx) },
      );
      return { provider: outcome.provider, url: outcome.url ?? null, lines: outcome.lines };
    } catch (error) {
      // The page gets its own words where the terminal's name a command (PANT-3649).
      if (error instanceof OperatorAddressError)
        throw new OperationError(readOnPage(ctx) && error.page !== undefined ? error.page : error.message);
      throw error;
    }
  },
};

export const OPERATOR_ADDRESS_OPERATIONS = [operatorAddressGetOperation, operatorAddressSetOperation] as const;
