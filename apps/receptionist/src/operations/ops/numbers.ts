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
import { NUMBERS_SEARCH_CAP } from '../../contracts/numbers.js';
import { untrusted } from '../../control/untrusted.js';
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

/** Where the next page of a search starts, as the answer before gave it. */
export const moreField = z.string().regex(/^\d{1,4}(\.\d{1,6})?$/, 'more must be the value of the answer before');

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

const words = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[\p{L}\p{M}\p{N} .,'’()/-]+$/u, 'use letters, digits and spaces only');

const searchInput = z.strictObject({
  slug: slugField,
  /** Left out together with everything else, the search starts near the company. */
  country: countryField.optional(),
  area_code: z
    .string()
    .trim()
    .regex(/^[0-9]{2,5}$/, 'area_code must be digits')
    .optional(),
  town: words(60).optional(),
  /** A state or province, by its two letters or its name. */
  region: words(40).optional(),
  contains: z
    .string()
    .trim()
    .regex(/^\+?[0-9A-Za-z .()-]{1,24}$/, 'contains must be digits or a word, up to 24 characters')
    .optional(),
  toll_free: z.boolean().default(false),
  limit: z.number().int().min(1).max(NUMBERS_SEARCH_CAP).default(NUMBERS_SEARCH_CAP),
  /** `more` of the answer before, with everything else the same. */
  more: moreField.optional(),
});

/** The town is the phone company's own text, or comes from an entry about the company. */
const outsideTown = () => untrusted(z.string(), { source: 'party' });

const searchOutput = z.strictObject({
  receptionist: z.string(),
  /** Set when the question named no place: the company's own area, and what that was read from. */
  near: z
    .strictObject({
      from: z.enum(['phone', 'address']).nullable(),
      country: z.string(),
      area_code: z.string().optional(),
      town: untrusted(z.string(), { source: 'operator' }).optional(),
      region: z.string().optional(),
    })
    .optional(),
  offers: z.array(
    z.strictObject({
      e164: z.string(),
      written: z.string(),
      locality: outsideTown().optional(),
      region: z.string().optional(),
      monthly_price: priceOutput.optional(),
      one_off_price: priceOutput.optional(),
      calls: z.boolean(),
      /** Absent when the phone company does not say. */
      texts: z.boolean().optional(),
      /** What the phone company demands before the number can be used. */
      needs: z
        .enum(['address', 'address_in_country', 'address_in_town', 'address_abroad', 'papers', 'terms'])
        .optional(),
    }),
  ),
  /** Pass it as `more` for the next ones; null when there are none. */
  more: z.string().nullable(),
  /** What this phone company can search by in this country. */
  filters: z.array(z.enum(['area_code', 'town', 'region', 'contains', 'toll_free'])),
  /** Only when nothing was found: places nearby where the phone company has numbers. */
  nearby: z.array(
    z.strictObject({
      area_code: z.string().optional(),
      town: outsideTown().optional(),
      region: z.string().optional(),
    }),
  ),
  next: z.string(),
});

/** Lists numbers on offer to a receptionist's carrier account. Changes nothing. */
export const numbersSearchOperation: Operation<typeof searchInput, typeof searchOutput> = {
  name: 'numbers.search',
  description:
    'Search the numbers on offer to a receptionist’s carrier account by area code, town and state, digits or a word, or toll free, with the prices as the carrier reports them. Starts near the company when no place is named. Buys nothing.',
  input: searchInput,
  output: searchOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, country, area_code, town, region, contains, toll_free, limit, more }) {
    const found = await carrier(() =>
      phoneNumbers(ctx).search(ctx.home, slug, {
        country,
        areaCode: area_code,
        town,
        region,
        contains,
        tollFree: toll_free,
        limit,
        from: more,
      }),
    );
    const { near, filters } = found;
    return {
      receptionist: slug,
      ...(near === undefined
        ? {}
        : {
            near: {
              from: near.from,
              country: near.country,
              ...(near.areaCode === undefined ? {} : { area_code: near.areaCode }),
              ...(near.town === undefined ? {} : { town: near.town }),
              ...(near.region === undefined ? {} : { region: near.region }),
            },
          }),
      offers: found.offers.map((offer) => ({
        e164: offer.e164,
        written: offer.written,
        ...(offer.locality === undefined ? {} : { locality: offer.locality }),
        ...(offer.region === undefined ? {} : { region: offer.region }),
        ...(offer.monthlyPrice === undefined ? {} : { monthly_price: { ...offer.monthlyPrice } }),
        ...(offer.oneOffPrice === undefined ? {} : { one_off_price: { ...offer.oneOffPrice } }),
        calls: offer.capabilities.voice,
        ...(offer.capabilities.sms === undefined ? {} : { texts: offer.capabilities.sms }),
        ...(offer.needs === undefined ? {} : { needs: offer.needs }),
      })),
      more: found.more ?? null,
      filters: [
        ...(filters.areaCode ? (['area_code'] as const) : []),
        ...(filters.town ? (['town'] as const) : []),
        ...(filters.region ? (['region'] as const) : []),
        ...(filters.digits ? (['contains'] as const) : []),
        ...(filters.tollFree ? (['toll_free'] as const) : []),
      ],
      nearby: found.nearby.map((place) => ({
        ...(place.areaCode === undefined ? {} : { area_code: place.areaCode }),
        ...(place.town === undefined ? {} : { town: place.town }),
        ...(place.region === undefined ? {} : { region: place.region }),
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
