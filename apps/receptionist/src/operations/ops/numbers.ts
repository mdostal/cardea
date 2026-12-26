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
import { untrusted } from '../../control/untrusted.js';
import { lastCallOn } from '../../phone/last-call.js';
import type { PhoneLines } from '../../phone/lines.js';
import { NUMBER_LABEL_MAX } from '../../phone/number-book.js';
import { normalisedNumber } from '../../wizard/steps/phone.js';
import { ForbiddenOperationError, OperationError, RejectedApprovalError } from '../registry.js';
import { type ChangeBy, mayReach, type Operation, type OperationContext, type PhoneNumberServices } from '../types.js';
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

/** What a person agreed to but what is stored now refuses: an approval of it is closed, never retried. */
async function agreed<T>(ctx: OperationContext, run: () => Promise<T>): Promise<T> {
  try {
    return await carrier(run);
  } catch (error) {
    if (ctx.approvalId !== undefined && error instanceof Error)
      throw new RejectedApprovalError('invalid', error.message);
    throw error;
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
    'Give a receptionist a phone number, its first or another one: use one it has or the account owns, or buy it from the carrier (charged monthly). Never buys twice. Terminal only.',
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

/** Every number of the install and what a person does with one (PANT-3521). */
export function phoneLines(ctx: OperationContext): PhoneLines {
  const lines = ctx.services.phoneLines;
  if (lines === undefined) {
    throw new OperationError('This build has no phone path wired; run it from the cardea command on the machine.');
  }
  return lines;
}

const listInput = z.strictObject({ slug: slugField.optional() });

const listOutput = z.strictObject({
  numbers: z.array(
    z.strictObject({
      number: z.string(),
      receptionist: z.string(),
      label: untrusted(z.string(), { source: 'operator' }).nullable(),
      /** The numbers adapter it came with. */
      company: z.string(),
      /** Who answers it by default; null when the receptionist's own choice does. */
      assistant: z.string().nullable(),
      /** Others that take turns with it when the receptionist picks by weight. */
      others: z.array(z.string()),
      /** The number the receptionist makes its own calls from. */
      main: z.boolean(),
      /** `live`: calls arrive now; `needs_start`: after cardea start; `problem`: not yet, see `problem`. */
      state: z.enum(['live', 'needs_start', 'problem']),
      problem: z.string().nullable(),
      last_call_at: z.string().nullable(),
    }),
  ),
  next: z.string(),
});

/** Lists the phone numbers of the install, or of one receptionist. Changes nothing and asks no phone company. */
export const numbersListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'numbers.list',
  description:
    'List every phone number of the install, or of one receptionist: which receptionist and assistant answer it, whether calls arrive now, and its last call.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  // Not slugArg: without a receptionist it lists every one the caller may reach.
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    if (slug !== undefined && !mayReach(ctx, slug)) throw new ForbiddenOperationError('numbers.list');
    const all = await phoneLines(ctx).list(ctx.home);
    const mine = all.filter((n) => mayReach(ctx, n.receptionist) && (slug === undefined || n.receptionist === slug));
    return {
      numbers: await Promise.all(
        mine.map(async (n) => ({
          number: n.e164,
          receptionist: n.receptionist,
          label: n.label,
          company: n.adapterId,
          assistant: n.assistant,
          others: n.others,
          main: n.main,
          state: n.state,
          problem: n.problem,
          last_call_at: (await lastCallOn(ctx.home, n, all))?.at ?? null,
        })),
      ),
      next: 'cardea numbers move <receptionist> <number> <other receptionist>',
    };
  },
};

const labelInput = z
  .strictObject({
    slug: slugField,
    number: numberField,
    label: z
      .string()
      .trim()
      .min(1)
      .max(NUMBER_LABEL_MAX)
      .regex(/^[^\p{Cc}]*$/u, 'label must be one line')
      .optional(),
    clear: z.boolean().optional(),
  })
  .refine((input) => (input.label !== undefined) !== (input.clear === true), {
    message: 'pass either a label or clear, not both',
  });
const labelOutput = z.strictObject({
  receptionist: z.string(),
  number: z.string(),
  status: z.enum(['stored', 'cleared']),
});

/** Names a number for the operator's own eyes; callers never hear it. */
export const numbersLabelOperation: Operation<typeof labelInput, typeof labelOutput> = {
  name: 'numbers.label',
  description: `Give one phone number a short label (at most ${NUMBER_LABEL_MAX} characters) for the operator's own list, or clear it. Callers never hear it.`,
  input: labelInput,
  output: labelOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, number, label }) {
    await carrier(() => phoneLines(ctx).label(ctx.home, slug, number, label ?? null));
    return { receptionist: slug, number, status: label === undefined ? 'cleared' : 'stored' };
  },
};

const moveInput = z.strictObject({
  slug: slugField,
  number: numberField,
  /** The receptionist that answers it from now on. */
  to: slugField,
});
const moveOutput = z.strictObject({
  receptionist: z.string(),
  number: z.string(),
  state: z.enum(['live', 'needs_start', 'problem']),
  problem: z.string().nullable(),
  next: z.string(),
});

/** Moves a number to another receptionist of this install: from then on calls to it are that receptionist's. */
export const numbersMoveOperation: Operation<typeof moveInput, typeof moveOutput> = {
  name: 'numbers.move',
  description:
    'Move one phone number to another receptionist of this install. From then on every call to it is answered by that one, under its rules, knowledge and assistants. Buys nothing. An inside receptionist gets no number. A person confirms it: at the terminal, or as a pending approval over the API and MCP.',
  input: moveInput,
  output: moveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ slug, number, to }) => `Move ${number} from ${slug} to ${to}; calls to it follow from then on`,
  confirm: {
    required: () => true,
    describe: ({ slug, number, to }) => `Move ${number} from ${slug} to ${to}. Calls to it follow from then on.`,
    scriptable: false,
  },
  async handler(ctx, { slug, number, to }) {
    if (!mayReach(ctx, to)) throw new ForbiddenOperationError('numbers.move');
    const line = await agreed(ctx, async () => {
      await notInside(ctx, to, 'moving a phone number to it');
      return phoneLines(ctx).move(ctx.home, { e164: number, from: slug, to }, changedBy(ctx));
    });
    return {
      receptionist: line.receptionist,
      number,
      state: line.state,
      problem: line.problem,
      next: line.state === 'needs_start' ? 'cardea start' : `cardea numbers assistant ${to} --number ${number}`,
    };
  },
};

const releaseInput = z.strictObject({ slug: slugField, number: numberField });
const releaseOutput = z.strictObject({ receptionist: z.string(), number: z.string(), note: z.string() });

/** What letting a number go does not do. */
export const STILL_CHARGED =
  'The phone company keeps charging for it until you cancel the number there. Cardea does not cancel it.';

/** Lets a number go: Cardea answers it no more. Nothing changes at the phone company. */
export const numbersReleaseOperation: Operation<typeof releaseInput, typeof releaseOutput> = {
  name: 'numbers.release',
  description:
    'Let one phone number go: Cardea answers calls to it no more. The phone company keeps charging for it until it is cancelled there; this does not cancel it. A person confirms it: at the terminal, or as a pending approval over the API and MCP.',
  input: releaseInput,
  output: releaseOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ slug, number }) => `Let ${number} of ${slug} go; the phone company keeps charging for it`,
  confirm: {
    required: () => true,
    describe: ({ slug, number }) => `Let ${number} go, so ${slug} answers it no more. ${STILL_CHARGED}`,
    scriptable: false,
  },
  async handler(ctx, { slug, number }) {
    await agreed(ctx, () => phoneLines(ctx).letGo(ctx.home, slug, number, changedBy(ctx)));
    return { receptionist: slug, number, note: STILL_CHARGED };
  },
};
