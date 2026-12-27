// The operations on a receptionist's phone agent (s28-phone-agent, proposed D139), on the CLI, the operator API and
// MCP (D27). The agent itself is chosen with `settings.adapter <slug> phone_agent <adapter>`.
//
// - `phone_agent.publish` and `phone_agent.remove` are approval-required (D41): over the API and MCP they only create
//   a pending approval. Publishing sends instructions written from public facts to another company.
// - `phone_agent.show` reads. No key is ever returned.
// - Every result says that Cardea's safety monitor (D38) cannot step in on these calls.
import { z } from 'zod';
import type { PhoneAgentServices } from '../../phone-agent/services.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

const agentOf = (ctx: OperationContext): PhoneAgentServices => {
  if (ctx.services.phoneAgent === undefined) throw new OperationError('phone agents are not available here.');
  return ctx.services.phoneAgent;
};

const slugInput = z.strictObject({ slug: slugField });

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

const publishText = ({ slug }: z.infer<typeof slugInput>): string =>
  `Publish the phone agent of ${slug}: instructions written from its public facts, tone and opening line go to the company that runs the agent, which then answers its number. Callers are told the call is recorded. Cardea's safety monitor cannot step in on these calls.`;

/** Creates or updates the agent at the provider and puts it on its number. */
export const phoneAgentPublishOperation: Operation<typeof slugInput, typeof publishOutput> = {
  name: 'phone_agent.publish',
  description:
    "Publish a receptionist's phone agent: write its instructions from public facts only, create or update the agent at the provider chosen for phone_agent, and put it on its number. A person has to approve it. Cardea's safety monitor cannot step in on these calls; the result says so.",
  input: slugInput,
  output: publishOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(publishText),
  confirm: { required: () => true, describe: publishText, scriptable: false },
  async handler(ctx, { slug }) {
    const result = await agentOf(ctx).publish(ctx.home, slug);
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

export const PHONE_AGENT_OPERATIONS = [
  phoneAgentPublishOperation,
  phoneAgentRemoveOperation,
  phoneAgentShowOperation,
] as const;
