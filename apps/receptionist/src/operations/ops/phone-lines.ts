// `numbers.list`, `numbers.assign` and `numbers.release` (PANT-3521): every phone number of the install, who answers
// each, moving one and letting one go. None of them asks the phone company for anything or spends money; buying is
// `numbers.buy` and the signed-in page. A change says whose rules and voice callers meet, so a person confirms it:
// at the terminal, or as a pending approval over the API and MCP (D41). The label is operator text.
import { z } from 'zod';
import { assistantSlugField } from '../../assistants/model.js';
import { readLineAssistant, readRole } from '../../assistants/store.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { runningService } from '../../home/run-file.js';
import { type Assignment, changeLine, importLines, LINE_LABEL_MAX, lines } from '../../phone/lines.js';
import { parseSlug } from '../../store/slug.js';
import { OperationError, RejectedApprovalError } from '../registry.js';
import { mayReach, type Operation, type OperationContext } from '../types.js';
import { carrier } from './carrier.js';
import { slugField } from './fields.js';
import { numberField } from './numbers.js';
import { assistantNames, receptionistNames } from './plain-words.js';

const listInput = z.strictObject({});
const lineOutput = z.strictObject({
  number: z.string(),
  /** The line's own id, as calls name it by `line_id` (PANT-3747); the same when the number moves. */
  id: z.string(),
  label: untrusted(z.string(), { source: 'operator' }),
  /** The receptionist whose phone company account holds the number; it stays that one when the number moves. */
  account: z.string(),
  /** The receptionist that answers it. */
  receptionist: z.string(),
  /** The assistant that answers it by default. */
  assistant: z.string(),
  /** Every assistant that may answer it, the default included. */
  allowed: z.array(z.string()),
  company: z.string(),
  /** `live`: calls arrive now; `needs_start`: after cardea start; `problem`: see `problem`. */
  state: z.enum(['live', 'needs_start', 'problem']),
  problem: z.string().nullable(),
  last_call_at: z.string().nullable(),
  /** The phone company looks up each caller's registered name (CNAM) and bills each call for it (PANT-3641). */
  name_lookup: z.boolean(),
  /** When Cardea found that changed at the phone company, not here, and took it over; null for a change made here. */
  name_lookup_changed_at: z.string().nullable(),
});
export type PhoneNumberView = z.infer<typeof lineOutput>;

/** Every number whose receptionist and account `can` reach, as the operator sees it. */
export async function phoneNumbersOf(home: HomePath, can: (slug: string) => boolean): Promise<PhoneNumberView[]> {
  await importLines(home);
  const running = runningService(home)?.publicUrl !== undefined;
  const found: PhoneNumberView[] = [];
  for (const line of await lines(home)) {
    const { account, target } = line;
    if (target === null || !can(target) || !can(account)) continue;
    const role = await readRole(home, target);
    const assistant =
      line.assistant ?? (await readLineAssistant(home, target)) ?? role?.pairing.defaultAssistant ?? target;
    const inside = role?.pairing.audience === 'inside';
    const problem = inside ? `${target} works for your team only, so it takes no calls.` : line.problem;
    found.push({
      number: line.number,
      id: line.line_id,
      label: line.label,
      account,
      receptionist: target,
      assistant,
      allowed: line.assistant === null ? [assistant] : (JSON.parse(line.allowed) as string[]),
      company: line.carrier,
      state: problem !== null ? 'problem' : running && line.bound === 1 ? 'live' : 'needs_start',
      problem,
      last_call_at: line.last_call === null ? null : new Date(line.last_call).toISOString(),
      name_lookup: line.name_lookup === 1,
      name_lookup_changed_at:
        line.name_lookup_changed_at === null ? null : new Date(line.name_lookup_changed_at).toISOString(),
    });
  }
  return found;
}

const listOutput = z.strictObject({ numbers: z.array(lineOutput) });
export const listLines: Operation<typeof listInput, typeof listOutput> = {
  name: 'numbers.list',
  description:
    'List the phone numbers of this install: which receptionist and assistants answer each, whether calls arrive now, the phone company, and when somebody last called.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  handler: async (ctx) => ({ numbers: await phoneNumbersOf(ctx.home, (slug) => mayReach(ctx, slug)) }),
};

/** What letting a number go does not do. */
export const STILL_CHARGED =
  'The phone company keeps charging for it until you cancel the number there. Cardea does not cancel it.';

/** Moves, sets or lets go of one number; not while its receptionist is on a call, which would be cut off. */
export async function changeNumber(
  ctx: Pick<OperationContext, 'home' | 'services'>,
  number: string,
  can: (slug: string) => boolean,
  next?: Partial<Assignment> & { target: string },
): Promise<Assignment | undefined> {
  await importLines(ctx.home);
  const now = (await phoneNumbersOf(ctx.home, can)).find((one) => one.number === number);
  if (now === undefined) throw new OperationError('That number is not here; see cardea numbers list.');
  const moves = next?.target !== now.receptionist;
  const slug = parseSlug(now.receptionist);
  if (moves && slug.ok && ctx.services.liveCalls !== undefined) {
    const live = await ctx.services.liveCalls(ctx.home, slug.slug);
    if (live.list().length > 0) {
      throw new OperationError(`${now.receptionist} is on a call. Try again when it has ended, so nobody is cut off.`);
    }
  }
  if (next === undefined) {
    await changeLine(ctx.home, number, can);
    return undefined;
  }
  const standing = moves
    ? ((await readRole(ctx.home, next.target))?.pairing.defaultAssistant ?? next.target)
    : now.assistant;
  const assistant = next.assistant ?? standing;
  const change: Assignment = {
    target: next.target,
    assistant,
    // The others go with the assistant they were chosen beside.
    allowed: next.allowed ?? (moves || next.assistant !== undefined ? [] : now.allowed),
    label: next.label ?? now.label,
  };
  await changeLine(ctx.home, number, can, change);
  return change;
}

/** What a person agreed to but the install refuses now: an approval of it is closed, never retried. */
async function agreed<T>(ctx: OperationContext, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (ctx.approvalId !== undefined && error instanceof OperationError) {
      throw new RejectedApprovalError('invalid', error.message);
    }
    throw error;
  }
}

const assignInput = z.strictObject({
  number: numberField,
  /** The receptionist that answers it from now on; its present one to change only the rest. */
  receptionist: slugField,
  /** Who answers by default; left out, the present one, or the new receptionist's default. */
  assistant: assistantSlugField.optional(),
  /** Others that take turns with it, when the receptionist picks by weight. */
  others: z.array(assistantSlugField).max(16).optional(),
  label: z
    .string()
    .trim()
    .max(LINE_LABEL_MAX)
    .regex(/^\P{Cc}*$/u, 'label must be on one line')
    .optional(),
});
const assignOutput = z.strictObject({
  number: z.string(),
  receptionist: z.string(),
  assistant: z.string(),
  allowed: z.array(z.string()),
});
export const assignLine: Operation<typeof assignInput, typeof assignOutput> = {
  name: 'numbers.assign',
  description:
    'Say who answers a phone number: one outside receptionist, its default assistant and others that take turns, and a label for your own list. Naming another receptionist moves the number: calls to it are answered by that one from then on. Buys nothing. A receptionist for the team only is refused. A person confirms it: at the terminal, or as a pending approval over the API and MCP.',
  input: assignInput,
  output: assignOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'receptionist',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: async ({ number, receptionist, assistant }, check) => {
    const who = (await receptionistNames(check, [receptionist]))(receptionist);
    const answers = assistant === undefined ? undefined : (await assistantNames(check))(assistant);
    return `Have ${who} answer calls to ${number}${answers === undefined || answers === who ? '' : `, usually as ${answers}`}`;
  },
  confirm: {
    required: () => true,
    describe: ({ number, receptionist }) => `Calls to ${number} are answered by ${receptionist} from now on.`,
    scriptable: false,
  },
  async handler(ctx, { number, receptionist, assistant, others, label }) {
    const change = await agreed(ctx, () =>
      changeNumber(ctx, number, (slug) => mayReach(ctx, slug), {
        target: receptionist,
        ...(assistant === undefined ? {} : { assistant }),
        ...(others === undefined ? {} : { allowed: others }),
        ...(label === undefined ? {} : { label }),
      }),
    );
    const stored = change as Assignment;
    return {
      number,
      receptionist,
      assistant: stored.assistant,
      allowed: [...new Set([stored.assistant, ...stored.allowed])],
    };
  },
};

const releaseInput = z.strictObject({ number: numberField });
const releaseOutput = z.strictObject({ number: z.string(), note: z.string() });
export const releaseLine: Operation<typeof releaseInput, typeof releaseOutput> = {
  name: 'numbers.release',
  description:
    'Let a phone number go: Cardea answers it no more. The phone company keeps charging for it until the number is cancelled there; Cardea does not cancel it. A person confirms it: at the terminal, or as a pending approval over the API and MCP.',
  input: releaseInput,
  output: releaseOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ number }) => `Let ${number} go; the phone company keeps charging for it`,
  confirm: {
    required: () => true,
    describe: ({ number }) => `Stop answering ${number}. ${STILL_CHARGED}`,
    scriptable: false,
  },
  async handler(ctx, { number }) {
    await agreed(ctx, () => changeNumber(ctx, number, (slug) => mayReach(ctx, slug)));
    return { number, note: STILL_CHARGED };
  },
};

/**
 * Turns the phone company's registered-name lookup for one number on or off (PANT-3641): the company first, then
 * the stored flag. Turning it on is for US numbers only; turning it off is never refused. Used by
 * `numbers.name_lookup` and the signed-in Phone numbers page.
 */
export async function changeNameLookup(
  ctx: Pick<OperationContext, 'home' | 'services'>,
  number: string,
  can: (slug: string) => boolean,
  on: boolean,
): Promise<void> {
  const line = (await phoneNumbersOf(ctx.home, can)).find((one) => one.number === number);
  if (line === undefined) throw new OperationError('That number is not here; see cardea numbers list.');
  if (on && !number.startsWith('+1')) {
    throw new OperationError('The phone company looks up registered names for US numbers only. Nothing was changed.');
  }
  const lookup = ctx.services.phoneNumbers?.nameLookup;
  if (lookup === undefined) {
    throw new OperationError('This build has no phone path wired; run it from the cardea command on the machine.');
  }
  await carrier(() => lookup(ctx.home, number, on));
}

/** What the registered-name lookup costs: said wherever it can be turned on (PANT-3641). */
export const NAME_LOOKUP_BILLED =
  'The phone company bills each call while this is on, whether or not it finds a name. US numbers only.';

/** What the name is, and is not: said with the billing note. */
export const NAME_LOOKUP_SHOWN =
  'The name shows to you as "listed as": outside text, not proof of who is calling. It unlocks nothing and the receptionist never says it.';

const nameLookupInput = z.strictObject({
  number: numberField,
  state: z.enum(['on', 'off']),
});
const nameLookupOutput = z.strictObject({ number: z.string(), name_lookup: z.boolean(), note: z.string() });
export const nameLookupLine: Operation<typeof nameLookupInput, typeof nameLookupOutput> = {
  name: 'numbers.name_lookup',
  description:
    'Have the phone company look up the registered name (CNAM) of each caller to a number, or stop. Off unless turned on. The phone company bills each call while it is on, whether or not it finds a name; US numbers only. The name shows to you as "listed as": outside text, not proof of who is calling; it unlocks nothing and the receptionist never says it. Plivo and Twilio only. A person confirms it: at the terminal, or as a pending approval over the API and MCP.',
  input: nameLookupInput,
  output: nameLookupOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ number, state }) =>
    state === 'on'
      ? `Look up the registered name of callers to ${number}; the phone company bills each call`
      : `Stop looking up the registered name of callers to ${number}`,
  confirm: {
    required: () => true,
    describe: ({ number, state }) =>
      state === 'on'
        ? `Look up the registered name of each caller to ${number}. ${NAME_LOOKUP_BILLED}`
        : `Stop looking up the registered name of callers to ${number}; the phone company stops billing for it.`,
    scriptable: false,
  },
  async handler(ctx, { number, state }) {
    const on = state === 'on';
    await agreed(ctx, () => changeNameLookup(ctx, number, (slug) => mayReach(ctx, slug), on));
    return {
      number,
      name_lookup: on,
      note: on ? `${NAME_LOOKUP_BILLED} ${NAME_LOOKUP_SHOWN}` : 'The phone company looks up no names for it now.',
    };
  },
};

/** Changes the address one number's phone company uses when Cardea cannot be reached (PANT-3654). */
export async function changeFallback(
  ctx: Pick<OperationContext, 'home' | 'services'>,
  number: string,
  can: (slug: string) => boolean,
  url: string | null,
): Promise<void> {
  const line = (await phoneNumbersOf(ctx.home, can)).find((one) => one.number === number);
  if (line === undefined) throw new OperationError('That number is not here; see cardea numbers list.');
  const fallback = ctx.services.phoneNumbers?.fallback;
  if (fallback === undefined) {
    throw new OperationError('This build has no phone path wired; run it from the cardea command on the machine.');
  }
  await carrier(() => fallback(ctx.home, number, url));
}

const fallbackInput = z.strictObject({
  number: numberField,
  /** An https address of the operator's own; `off` takes it away. */
  address: z.union([
    z.literal('off'),
    z
      .string()
      .max(2000)
      .url()
      .refine((value) => value.startsWith('https://'), 'The address must start with https://.'),
  ]),
});
const fallbackOutput = z.strictObject({ number: z.string(), fallback: z.string().nullable(), note: z.string() });
export const fallbackLine: Operation<typeof fallbackInput, typeof fallbackOutput> = {
  name: 'numbers.fallback',
  description:
    "Give the phone company of a number an https address of your own that it asks for a call when Cardea cannot be reached, or take it away with off. The phone company gets it together with Cardea's own address. A call that address answers is not shown in Calls. Plivo only. A person confirms it: at the terminal, or as a pending approval over the API and MCP.",
  input: fallbackInput,
  output: fallbackOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ number, address }) =>
    address === 'off'
      ? `Take away the address for calls to ${number} when Cardea cannot be reached`
      : `Send calls to ${number} to ${address} when Cardea cannot be reached`,
  confirm: {
    required: () => true,
    describe: ({ number, address }) =>
      address === 'off'
        ? `Take away the address the phone company uses for ${number} when Cardea cannot be reached.`
        : `When Cardea cannot be reached, the phone company asks ${address} what to do with a call to ${number}.`,
    scriptable: false,
  },
  async handler(ctx, { number, address }) {
    const url = address === 'off' ? null : address;
    await agreed(ctx, () => changeFallback(ctx, number, (slug) => mayReach(ctx, slug), url));
    return {
      number,
      fallback: url,
      note:
        url === null
          ? 'The phone company has no address for when Cardea cannot be reached now.'
          : 'A call that address answers is not shown in Calls; one nobody answered is, once Cardea is back.',
    };
  },
};
