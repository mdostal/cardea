// The operations on a receptionist's phone agent (s28-phone-agent, proposed D139), on the CLI, the operator API and
// MCP (D27). The agent itself is chosen with `settings.adapter <slug> phone_agent <adapter>`.
//
// - `phone_agent.publish` and `phone_agent.remove` are approval-required (D41): over the API and MCP they only create
//   a pending approval. Publishing sends instructions written from public facts to another company.
// - `phone_agent.show` reads. No key is ever returned.
// - Every result says that Cardea's safety monitor (D38) cannot step in on these calls.
import { z } from 'zod';
import { ADAPTER_NOTES } from '../../adapters/stack.js';
import { PHONE_AGENT_CAPABILITY, phoneAgentFactsOf } from '../../contracts/phone-agent.js';
import type { PhoneAgentServices } from '../../phone-agent/services.js';
import { receptionistSettings } from '../../settings/service.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

const agentOf = (ctx: OperationContext): PhoneAgentServices => {
  if (ctx.services.phoneAgent === undefined) throw new OperationError('phone agents are not available here.');
  return ctx.services.phoneAgent;
};

const slugInput = z.strictObject({ slug: slugField });

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

/** A voice id as the adapters accept one; the adapter's own settings check it again. */
const voiceField = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9._:-]+$/, 'a voice id is letters, digits and . _ : -');
/** A number already in the provider account; Cardea never buys one. */
const numberField = z.string().regex(/^\+[1-9]\d{6,14}$/, 'a number in E.164, like +15551234567');

const publishInput = z.strictObject({ slug: slugField, voice: voiceField.optional(), number: numberField.optional() });

const publishOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  agent_id: z.string(),
  created: z.boolean(),
  number: z.string().nullable(),
  attached: z.boolean(),
  monitor: z.string(),
  next: z.string(),
});

const publishText = ({ slug, voice, number }: z.infer<typeof publishInput>): string => {
  const chosen = [
    ...(voice === undefined ? [] : [`the voice ${voice}`]),
    ...(number === undefined ? [] : [`the number ${number}`]),
  ];
  const withChoice = chosen.length === 0 ? '' : `, with ${chosen.join(' on ')}`;
  return `Publish the phone agent of ${slug}${withChoice}: instructions written from its public facts, tone and opening line go to the company that runs the agent, which then answers its number. Callers are told the call is recorded. Cardea's safety monitor cannot step in on these calls.`;
};

/** Keeps the voice and number in the chosen adapter's own settings, so a later publish uses them too. */
async function keepChoice(
  ctx: OperationContext,
  slug: string,
  given: { voice?: string | undefined; number?: string | undefined },
): Promise<void> {
  if (given.voice === undefined && given.number === undefined) return;
  const read = await receptionistSettings(ctx.home, slug as Slug);
  if (!read.ok) throw new OperationError(read.reason);
  const chosen = read.settings.document.adapters[PHONE_AGENT_CAPABILITY];
  if (chosen == null) {
    throw new OperationError(
      `${slug} has no phone agent chosen. Choose one with cardea settings adapter ${slug} phone_agent <adapter>.`,
    );
  }
  const settings = {
    ...(chosen.settings as Record<string, unknown>),
    ...(given.voice === undefined ? {} : { voice_id: given.voice }),
    ...(given.number === undefined ? {} : { number: given.number }),
  };
  const result = await ctx.services.setAdapter(
    ctx.home,
    { slug: slug as Slug, capability: PHONE_AGENT_CAPABILITY, adapter: chosen.id, settings },
    changedBy(ctx),
  );
  if (!result.ok) throw new OperationError(result.reason);
}

/** Creates or updates the agent at the provider and puts it on its number. */
export const phoneAgentPublishOperation: Operation<typeof publishInput, typeof publishOutput> = {
  name: 'phone_agent.publish',
  description:
    "Publish a receptionist's phone agent: write its instructions from public facts only, create or update the agent at the provider chosen for phone_agent, and put it on its number. voice and number (one already in the provider account, see phone_agent.options) are kept in the adapter's settings first. A person has to approve it. Cardea's safety monitor cannot step in on these calls; the result says so.",
  input: publishInput,
  output: publishOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(publishText),
  confirm: { required: () => true, describe: publishText, scriptable: false },
  async handler(ctx, { slug, voice, number }) {
    const agent = agentOf(ctx);
    await keepChoice(ctx, slug, { voice, number });
    const result = await agent.publish(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    return {
      receptionist: slug,
      adapter: result.adapter,
      agent_id: result.agentId,
      created: result.created,
      number: result.number ?? null,
      attached: result.attached,
      monitor: result.monitor,
      next: `cardea phone-agent show ${slug}`,
    };
  },
};

const removeOutput = z.strictObject({
  receptionist: z.string(),
  removed: z.boolean(),
  agent_id: z.string().nullable(),
  detached: z.boolean(),
  deleted: z.boolean(),
  /** What is still at the provider, for the operator to clear by hand. Empty when nothing is. */
  left: z.array(z.string()),
  monitor: z.string(),
});

const removeText = ({ slug }: z.infer<typeof slugInput>): string =>
  `Remove the phone agent of ${slug}: take it off its number and delete it at the company that runs it. Calls already kept stay in Cardea's records.`;

/** Takes the agent off its number and deletes it at the provider. */
export const phoneAgentRemoveOperation: Operation<typeof slugInput, typeof removeOutput> = {
  name: 'phone_agent.remove',
  description:
    "Remove a receptionist's phone agent: take it off its number, delete it at the provider and forget it here. A person has to approve it. When the provider cannot be reached, the result lists what is left there.",
  input: slugInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(removeText),
  confirm: { required: () => true, describe: removeText, scriptable: false },
  async handler(ctx, { slug }) {
    const result = await agentOf(ctx).remove(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    return {
      receptionist: slug,
      removed: result.removed,
      agent_id: result.agentId ?? null,
      detached: result.detached,
      deleted: result.deleted,
      left: [...result.left],
      monitor: result.monitor,
    };
  },
};

const showOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string().nullable(),
  published: z
    .strictObject({
      adapter: z.string(),
      agent_id: z.string(),
      number: z.string().nullable(),
      published_at: z.string(),
    })
    .nullable(),
  price: z.strictObject({ cents_per_minute: z.number(), source: z.string() }).nullable(),
  setup: z.string().nullable(),
  monitor: z.string(),
});

/** What phone agent a receptionist has chosen and what is published. */
export const phoneAgentShowOperation: Operation<typeof slugInput, typeof showOutput> = {
  name: 'phone_agent.show',
  description:
    'Show the phone agent a receptionist has chosen, what is published at the provider (agent id, number, when), what it costs a minute and what to know before using it. Never a key.',
  input: slugInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const shown = await agentOf(ctx).show(ctx.home, slug);
    return {
      receptionist: slug,
      adapter: shown.adapter,
      published:
        shown.published === null
          ? null
          : {
              adapter: shown.published.adapter,
              agent_id: shown.published.agentId,
              number: shown.published.number,
              published_at: shown.published.publishedAt,
            },
      price: shown.price === null ? null : { cents_per_minute: shown.price.centsPerMinute, source: shown.price.source },
      setup: shown.setup,
      monitor: shown.monitor,
    };
  },
};

const optionsOutput = z.strictObject({
  receptionist: z.string(),
  /** Cardea answering itself: the voice runner in use and what its adapter says it costs. */
  cardea: z.strictObject({ runner: z.string().nullable(), cost: z.string().nullable() }),
  /** Every phone agent this build offers, with what its adapter says about price and who hears the calls. */
  offers: z.array(
    z.strictObject({
      adapter: z.string(),
      title: z.string(),
      cents_per_minute: z.number(),
      price_source: z.string(),
      audio_goes_to: z.string(),
      better: z.string(),
      worse: z.string(),
      sign_up_url: z.string(),
    }),
  ),
  /** The phone agent chosen now, and its voice and number. */
  adapter: z.string().nullable(),
  voice: z.string().nullable(),
  number: z.string().nullable(),
  voices: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  /** The numbers already in the account; `taken` when one of this install's phone channels answers it. */
  numbers: z.array(z.strictObject({ number: z.string(), taken: z.boolean() })),
  /** Why the lists are empty, in plain words; null when they were read. */
  reason: z.string().nullable(),
  monitor: z.string(),
});

/** What answers the phone can be, and the voices and numbers in the chosen phone agent's account. */
export const phoneAgentOptionsOperation: Operation<typeof slugInput, typeof optionsOutput> = {
  name: 'phone_agent.options',
  description:
    "Show who can answer a receptionist's phone: Cardea itself, or each phone agent this build offers, with its price a minute and who hears the calls, as the adapter says. When a phone agent is chosen and its key works, also the voices and the numbers already in that account. Never buys a number; never a key.",
  input: slugInput,
  output: optionsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const agent = agentOf(ctx);
    const registry = ctx.services.wizard?.registry;
    const offers = (registry?.byCapability(PHONE_AGENT_CAPABILITY) ?? []).flatMap((descriptor) => {
      const facts = phoneAgentFactsOf(descriptor);
      return facts === undefined
        ? []
        : [
            {
              adapter: descriptor.id,
              title: descriptor.title,
              cents_per_minute: facts.price.centsPerMinute,
              price_source: facts.price.source,
              audio_goes_to: facts.audioGoesTo,
              better: facts.better,
              worse: facts.worse,
              sign_up_url: facts.signUpUrl,
            },
          ];
    });
    const read = await receptionistSettings(ctx.home, slug);
    if (!read.ok) throw new OperationError(read.reason);
    const runner = read.settings.document.adapters.voice_runtime?.id ?? null;
    const choices = await agent.choices(ctx.home, slug);
    const shown = await agent.show(ctx.home, slug);
    return {
      receptionist: slug,
      cardea: { runner, cost: runner === null ? null : (ADAPTER_NOTES[runner] ?? null) },
      offers,
      adapter: choices.adapter,
      voice: choices.voiceId,
      number: choices.number,
      voices: [...choices.voices],
      numbers: [...choices.numbers],
      reason: choices.reason,
      monitor: shown.monitor,
    };
  },
};

export const PHONE_AGENT_OPERATIONS = [
  phoneAgentOptionsOperation,
  phoneAgentPublishOperation,
  phoneAgentRemoveOperation,
  phoneAgentShowOperation,
] as const;
