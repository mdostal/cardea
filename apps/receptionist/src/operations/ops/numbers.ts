// `numbers.search`, `numbers.buy`, `numbers.bind` and `tunnel.status` (s1-wizard-e2e): the staged
// phone actions of the setup wizard as operations, so the CLI wizard, the operator API and MCP share
// one set of functions.
//
// Searching is read-only at the carrier. Buying spends money and binding changes where a number's
// calls go, so both are done by a person at this machine's terminal (D41): over the API and MCP they
// change nothing, whatever confirmation the call claims to carry. This build has no approvals queue
// yet (f6b-approvals), so a remote call is refused with the terminal command instead of left as a
// pending approval; that refusal is the seam the approvals story replaces.
import { z } from 'zod';
import { insideRoleRefusal, roleAudienceOf } from '../../assistants/audience.js';
import { normalisedNumber } from '../../wizard/steps/phone.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext, PhoneNumberServices } from '../types.js';
import { slugField } from './fields.js';

/** The CLI group name for the numbers operations. */
export const NUMBERS_COMMAND = 'numbers';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
});

const countryField = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/, 'country must be a two-letter country code, for example US')
  .transform((value) => value.toUpperCase());

export const numberField = z.string().transform((value, ctx): string => {
  const e164 = normalisedNumber(value);
  if (e164 === undefined) {
    ctx.addIssue({ code: 'custom', message: 'must be a phone number in international form, for example +1…' });
    return z.NEVER;
  }
  return e164;
});

const priceOutput = z.strictObject({ amount: z.string(), currency: z.string() });

function phoneNumbers(ctx: OperationContext): PhoneNumberServices {
  const numbers = ctx.services.phoneNumbers;
  if (numbers === undefined) {
    throw new OperationError('This build has no phone path wired; run it from the cardea command on the machine.');
  }
  return numbers;
}

/** A person at this machine's terminal confirmed it; anything else changes nothing. */
function atTerminal(ctx: OperationContext, what: string, command: string): void {
  if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt') {
    throw new OperationError(
      `${what}, so a person confirms it at the terminal: run ${command} on the machine. Nothing was changed.`,
    );
  }
}

/** A phone number is a public line: an inside role is never given one (PANT-3339). */
async function notInside(ctx: OperationContext, slug: string, what: string): Promise<void> {
  if ((await roleAudienceOf(ctx.home, slug)) === 'inside') throw new OperationError(insideRoleRefusal(slug, what));
}

/** The carrier's failure in Cardea's own words; anything unexpected names no carrier detail. */
async function carrier<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OperationError) throw error;
    if (error instanceof Error && error.name === 'NumbersError') throw new OperationError(error.message);
    throw new OperationError(
      `an unexpected ${error instanceof Error ? error.name : 'failure'} at the carrier; nothing more is known here.`,
    );
  }
}

const searchInput = z.strictObject({
  slug: slugField,
  country: countryField.default('US'),
  area_code: z
    .string()
    .trim()
    .regex(/^[0-9]{2,5}$/, 'area_code must be digits')
    .optional(),
  contains: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z*+]{1,16}$/, 'contains must be up to 16 digits, letters, + or *')
    .optional(),
  limit: z.number().int().min(1).max(10).default(10),
});

const searchOutput = z.strictObject({
  receptionist: z.string(),
  offers: z.array(
    z.strictObject({ e164: z.string(), locality: z.string().optional(), monthly_price: priceOutput.optional() }),
  ),
  next: z.string(),
});

/** Lists numbers on offer to a receptionist's carrier account. Changes nothing. */
export const numbersSearchOperation: Operation<typeof searchInput, typeof searchOutput> = {
  name: 'numbers.search',
  description:
    'Search the numbers on offer to a receptionist’s carrier account, with the monthly price as the carrier reports it. Buys nothing.',
  input: searchInput,
  output: searchOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, country, area_code, contains, limit }) {
    const offers = await carrier(() =>
      phoneNumbers(ctx).search(ctx.home, slug, {
        country,
        ...(area_code === undefined ? {} : { areaCode: area_code }),
        ...(contains === undefined ? {} : { contains }),
        limit,
      }),
    );
    return {
      receptionist: slug,
      offers: offers.map((offer) => ({
        e164: offer.e164,
        ...(offer.locality === undefined ? {} : { locality: offer.locality }),
        ...(offer.monthlyPrice === undefined ? {} : { monthly_price: { ...offer.monthlyPrice } }),
      })),
      next: `cardea numbers buy ${slug} <number>`,
    };
  },
};

const buyInput = z.strictObject({ slug: slugField, number: numberField, country: countryField.default('US') });

const buyOutput = z.strictObject({
  receptionist: z.string(),
  number: z.string(),
  /** `kept`: the receptionist had it; `owned`: the account had it; `bought`: purchased now. */
  how: z.enum(['kept', 'owned', 'bought']),
  monthly_price: priceOutput.optional(),
  next: z.string(),
});

/** Gives a receptionist a number: one it has, one the account owns, or one bought now. At most one purchase. */
export const numbersBuyOperation: Operation<typeof buyInput, typeof buyOutput> = {
  name: 'numbers.buy',
  description:
    'Give a receptionist a phone number: use the one it has or the account owns, or buy it from the carrier (charged monthly). Never buys twice. Terminal only.',
  input: buyInput,
  output: buyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, number }) =>
      `Buy ${number} for ${slug} unless the carrier account already owns it; the carrier charges it monthly.`,
    // Money: a person at the terminal agrees; --yes, the API and MCP cannot.
    scriptable: false,
  },
  async handler(ctx, { slug, number, country }) {
    atTerminal(ctx, 'Buying a number costs money', `cardea numbers buy ${slug} ${number}`);
    await notInside(ctx, slug, 'giving it a phone number');
    const bought = await carrier(() =>
      phoneNumbers(ctx).buy(ctx.home, slug, { e164: number, country }, changedBy(ctx)),
    );
    return {
      receptionist: slug,
      number: bought.e164,
      how: bought.how,
      ...(bought.monthlyPrice === undefined ? {} : { monthly_price: { ...bought.monthlyPrice } }),
      next: `cardea numbers bind ${slug}`,
    };
  },
};

const bindInput = z.strictObject({ slug: slugField });

const bindOutput = z.strictObject({
  receptionist: z.string(),
  number: z.string(),
  /** `now`: bound to the stored public address; `at_start`: `cardea start` binds it to the tunnel's. */
  bound: z.enum(['now', 'at_start']),
  next: z.string(),
});

/** Points a receptionist's number at this install's public address. Binding the same address again changes nothing. */
export const numbersBindOperation: Operation<typeof bindInput, typeof bindOutput> = {
  name: 'numbers.bind',
  description:
    'Point a receptionist’s phone number at this install’s public address, or leave it to cardea start when the address is a quick tunnel’s. Terminal only.',
  input: bindInput,
  output: bindOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug }) => `Point the calls to ${slug}’s phone number at this install.`,
    // A carrier change: a person at the terminal agrees; --yes, the API and MCP cannot.
    scriptable: false,
  },
  async handler(ctx, { slug }) {
    atTerminal(ctx, 'Binding a number changes where its calls go', `cardea numbers bind ${slug}`);
    await notInside(ctx, slug, 'binding a phone number to it');
    const bound = await carrier(() => phoneNumbers(ctx).bind(ctx.home, slug));
    return { receptionist: slug, number: bound.e164, bound: bound.bound, next: 'cardea doctor' };
  },
};

const tunnelInput = z.strictObject({});

const tunnelOutput = z.strictObject({
  provider: z.string().nullable(),
  /** The stored public address; a quick tunnel's is the one of the last start and changes on the next. */
  public_base_url: z.string().nullable(),
  findings: z.array(z.strictObject({ id: z.string(), level: z.enum(['ok', 'warn', 'fail']), message: z.string() })),
});

/** How callers reach this install. Offline: reads the stored settings and the pinned binary. */
export const tunnelStatusOperation: Operation<typeof tunnelInput, typeof tunnelOutput> = {
  name: 'tunnel.status',
  description:
    'Show how callers reach this install: the public address provider, the stored address and the offline checks.',
  input: tunnelInput,
  output: tunnelOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    if (ctx.services.tunnelStatus === undefined) {
      throw new OperationError('This build has no public address wired.');
    }
    const status = await ctx.services.tunnelStatus(ctx.home);
    return {
      provider: status.provider ?? null,
      public_base_url: status.publicBaseUrl ?? null,
      findings: status.findings.map(({ id, level, message }) => ({ id, level, message })),
    };
  },
};
