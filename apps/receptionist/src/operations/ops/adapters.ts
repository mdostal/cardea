// The adapter operations (R0.14): list the capabilities and their adapters, show one adapter, and
// check the adapter one receptionist uses for a capability. All three have scope `read`;
// `adapters.check` writes and deletes only the adapter's declared probe name. No output holds a value.
import { isAdapterId } from '@cardea/conversation';
import { z } from 'zod';
import { plannedAdapter, plannedRefusalFor } from '../../adapters/planned.js';
import { CAN_BE_CHOSEN, NOT_AVAILABLE, NOT_SET, PLANNED } from '../../capabilities.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

const capabilityField = z
  .string()
  .regex(/^[a-z][a-z_]{0,31}$/, 'a capability id looks like secrets; run cardea adapters list');
const listInput = z.strictObject({ capability: capabilityField.optional() });

const listOutput = z.strictObject({
  capabilities: z.array(z.string()),
  adapters: z.array(
    z.strictObject({
      capability: z.string(),
      adapter: z.string().nullable(),
      title: z.string().nullable(),
      state: z.enum(['active', 'alternative', CAN_BE_CHOSEN, NOT_AVAILABLE, PLANNED]),
      choose: z.string().nullable(),
      /** On a planned adapter only: the ticket that builds it and one line on what it will do. */
      ticket: z.string().optional(),
      about: z.string().optional(),
    }),
  ),
});

/** Lists every capability with the adapters registered for it. */
export const adaptersListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'adapters.list',
  description:
    'List all capabilities or one capability with their adapters: the active one, the alternatives beside it, and those that can be chosen, each with the command that chooses it. A capability with no adapter is "not available in this version". An adapter that is planned and not built yet is listed after the built ones with the state "planned" and its ticket; it cannot be chosen.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { capability: filter }) {
    const listing = await ctx.services.listAdapters(ctx.home);
    if (filter !== undefined && !listing.capabilities.includes(filter))
      throw new OperationError(`Unknown capability ${filter}; run cardea adapters list.`);
    return {
      capabilities: filter === undefined ? [...listing.capabilities] : [filter],
      adapters: listing.adapters
        .filter((row) => filter === undefined || row.capability === filter)
        .map(({ capability, adapter, title, state, choose, planned }) => ({
          capability,
          adapter,
          title,
          state: state === 'unavailable' ? NOT_AVAILABLE : state === 'choosable' ? CAN_BE_CHOSEN : state,
          choose,
          ...(planned === undefined ? {} : { ticket: planned.ticket, about: planned.about }),
        })),
    };
  },
};

const adapterIdField = z
  .string()
  .max(64)
  .refine(isAdapterId, 'an adapter id looks like secrets.local; run cardea adapters list');

const showInput = z.strictObject({ adapter: adapterIdField });

const showOutput = z.strictObject({
  adapter: z.string(),
  capability: z.string(),
  title: z.string(),
  summary: z.string(),
  firstParty: z.boolean(),
  settingsVersion: z.number(),
  settings: z.array(z.strictObject({ field: z.string(), type: z.string(), required: z.boolean() })),
  declared: z.array(
    z.strictObject({ name: z.string(), purpose: z.string(), required: z.boolean(), receptionistOnly: z.boolean() }),
  ),
  wizardSteps: z.array(z.strictObject({ step: z.string(), title: z.string(), fields: z.array(z.string()) })),
  doctor: z.string(),
  next: z.string(),
});

/** Shows what one adapter declares: names and descriptions, never a value. */
export const adaptersShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'adapters.show',
  description:
    'Show one adapter: its settings fields, the names of the protected values it declares, its wizard steps and its doctor check. Values are never shown.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { adapter }) {
    const details = await ctx.services.showAdapter(ctx.home, adapter);
    if (details === undefined) {
      const planned = plannedAdapter(adapter);
      if (planned !== undefined) throw new OperationError(plannedRefusalFor(planned));
      throw new OperationError(`There is no adapter ${adapter}; run cardea adapters list.`);
    }
    return {
      ...details,
      doctor: 'An offline check, run by cardea doctor and by cardea adapters check.',
      next: `cardea adapters check <slug> ${details.capability}`,
    };
  },
};

const checkInput = z.strictObject({
  slug: slugField,
  capability: capabilityField,
});

const checkOutput = z.strictObject({
  receptionist: z.string(),
  capability: z.string(),
  adapter: z.string().nullable(),
  status: z.enum(['ok', 'warn', NOT_SET, NOT_AVAILABLE]),
  probe: z.enum(['ok', 'skipped']),
  findings: z.array(
    z.strictObject({ level: z.enum(['ok', 'note', 'warn']), message: z.string(), fix: z.string().optional() }),
  ),
});

/** Runs the adapter's doctor and the probe round trip for one receptionist; any failure is an error naming the fix. */
export const adaptersCheckOperation: Operation<typeof checkInput, typeof checkOutput> = {
  name: 'adapters.check',
  description:
    'Check the adapter a receptionist uses for a capability, offline: its doctor findings, a memory self-test for memory, and, where the adapter declares the probe name, a set, read and delete of it.',
  input: checkInput,
  output: checkOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, capability }) {
    const result = await ctx.services.checkAdapter(ctx.home, { slug, capability });
    if (!result.ok) throw new OperationError(result.reason);
    const failed = result.findings.filter((finding) => finding.level === 'fail');
    if (failed.length > 0) {
      throw new OperationError(
        failed.map(({ message, fix }) => (fix === undefined ? message : `${message} Fix: ${fix}`)).join('\n'),
      );
    }
    const findings = result.findings.flatMap(({ level, message, fix }) =>
      level === 'fail' ? [] : [{ level, message, ...(fix === undefined ? {} : { fix }) }],
    );
    return {
      receptionist: result.receptionist,
      capability: result.capability,
      adapter: result.adapter,
      status:
        result.adapter === null
          ? result.noneInBuild
            ? NOT_AVAILABLE
            : NOT_SET
          : findings.some((finding) => finding.level === 'warn')
            ? 'warn'
            : 'ok',
      probe: result.probe === 'ok' ? 'ok' : 'skipped',
      findings,
    };
  },
};
