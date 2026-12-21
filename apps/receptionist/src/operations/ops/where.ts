// Where Cardea runs (s11-where-it-runs, D75), on the CLI, the operator API and MCP alike (D27):
//
//   where.show            the user service of this machine (read)
//   where.service.install writes and starts the user service that runs Cardea at boot (write)
//   where.service.remove  stops and removes it (write, confirmed)
//   where.move            moves a receptionist to the operator's own server over SSH (D41: approved
//                         by a person at the terminal; API and MCP only leave a pending approval)
//   where.receive         the server's side of a move: takes in the copied receptionist (D41)
//   where.model.check     times the receptionist's model when it runs on this machine (read)

import { z } from 'zod';
import { CALL_LATENCY_LIMIT_MS, slowModelWarning } from '../../adapters/llm/latency.js';
import { sshHostProblem } from '../../where/host.js';
import { MoveError, moveSummary } from '../../where/move.js';
import { receiveReceptionist } from '../../where/receive.js';
import { SERVICE_KINDS, ServiceError, ServiceLayoutError } from '../../where/service.js';
import type { WhereServices } from '../../where/services.js';
import { OperationError } from '../registry.js';
import { type Operation, type OperationContext, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { hostInspect, hostQuote, hostRelease, hostRent } from './host.js';

function where(ctx: OperationContext): WhereServices {
  if (ctx.services.where === undefined) {
    throw new OperationError('Choosing where Cardea runs is not available in this process.');
  }
  return ctx.services.where;
}

/** A failure of a host, a service manager or a move, as a message the operator can act on. */
async function plainly<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MoveError || error instanceof ServiceError || error instanceof ServiceLayoutError) {
      throw new OperationError(error.message);
    }
    throw error;
  }
}

export const serviceView = z.strictObject({
  kind: z.enum(SERVICE_KINDS),
  installed: z.boolean(),
  enabled: z.boolean(),
  active: z.boolean(),
  /** False while the user's services wait for a login; null when that could not be read. */
  starts_at_boot: z.boolean().nullable(),
});

const showInput = z.strictObject({});
const showOutput = z.strictObject({
  place: z.literal('this machine'),
  service: serviceView.nullable(),
  next: z.string().optional(),
});

export const whereShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'where.show',
  description: "Show where Cardea runs: this machine's user service that starts it at boot, if one is installed.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const service = await where(ctx).serviceState(ctx.home);
    return {
      place: 'this machine',
      service,
      ...(service === null ? { next: 'cardea where service install --kind systemd' } : {}),
    };
  },
};

const installInput = z.strictObject({ kind: z.enum(SERVICE_KINDS).default('systemd') });
const installOutput = z.strictObject({ service: serviceView, lines: z.array(z.string()), next: z.string() });

export const whereServiceInstallOperation: Operation<typeof installInput, typeof installOutput> = {
  name: 'where.service.install',
  description:
    'Install a user service on this machine that starts Cardea at boot: a systemd user unit running Node, or a Podman container started by systemd.',
  input: installInput,
  output: installOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  handler: (ctx, input) =>
    plainly(async () => ({ ...(await where(ctx).installService(ctx.home, input.kind)), next: 'cardea status' })),
};

const removeInput = z.strictObject({});
const removeOutput = z.strictObject({ removed: z.boolean(), lines: z.array(z.string()) });

export const whereServiceRemoveOperation: Operation<typeof removeInput, typeof removeOutput> = {
  name: 'where.service.remove',
  description: "Stop and remove this machine's Cardea user service; Cardea then runs only when started by hand.",
  input: removeInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: () => 'Stop and remove the Cardea user service of this machine.',
    scriptable: true,
  },
  handler: (ctx) => plainly(() => where(ctx).removeService(ctx.home)),
};

export const sshHostField = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const problem = sshHostProblem(value);
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
  });

const moveInput = z.strictObject({ slug: slugField, host: sshHostField });
const moveOutput = z.strictObject({
  receptionist: z.string(),
  host: z.string(),
  runtime: z.enum(['node', 'podman']),
  service: serviceView,
  answering: z.boolean(),
  operator_address: z.string(),
  reach: z.string(),
  secrets_to_enter: z.array(z.string()),
  lines: z.array(z.string()),
});

export const whereMoveOperation: Operation<typeof moveInput, typeof moveOutput> = {
  name: 'where.move',
  description:
    "Move a receptionist to the operator's own server over SSH: check Node 24 or Podman there, install Cardea, copy its settings without secrets and start it as a user service.",
  input: moveInput,
  output: moveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: { required: () => true, describe: moveSummary, scriptable: false },
  handler: (ctx, input) => plainly(() => where(ctx).move(ctx.home, input)),
};

const receiveInput = z.strictObject({
  from: z.string().trim().min(1, 'pass --from <dir>, the copy where.move left on this server'),
});
const receiveOutput = z.strictObject({
  receptionist: z.string(),
  created: z.array(z.string()),
  required_secrets: z.array(z.string()),
  next: z.string(),
});

export const whereReceiveOperation: Operation<typeof receiveInput, typeof receiveOutput> = {
  name: 'where.receive',
  description:
    'Take in a receptionist moved here from another machine: create the instance home and its operator token when missing, restore the copy, and leave it blocked until its secrets are typed in here.',
  input: receiveInput,
  output: receiveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  async handler(ctx, input) {
    const result = await receiveReceptionist(ctx.home, { from: input.from, via: surfaceOf(ctx), actor: ctx.actor });
    if (!result.ok) throw new OperationError(result.reason);
    return {
      receptionist: result.slug,
      created: result.created,
      required_secrets: result.requiredSecrets,
      next: 'cardea doctor',
    };
  },
};

const checkInput = z.strictObject({ slug: slugField });
const checkOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string().nullable(),
  /** `ok`: timed and fast enough; `slow`: timed, too slow for calls; the rest were not timed. */
  result: z.enum(['ok', 'slow', 'hosted', 'none', 'failed']),
  latency_ms: z.number().int().nonnegative().optional(),
  limit_ms: z.number().int(),
  lines: z.array(z.string()),
});

export const whereModelCheckOperation: Operation<typeof checkInput, typeof checkOutput> = {
  name: 'where.model.check',
  description:
    "Make one check call to the receptionist's model when it runs on this machine (an OpenAI-compatible local server) and say whether it answers fast enough for calls.",
  input: checkInput,
  output: checkOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const { adapter, check } = await where(ctx).checkModel(ctx.home, slug);
    const base = { receptionist: slug, adapter, limit_ms: CALL_LATENCY_LIMIT_MS };
    if (check.checked) {
      return {
        ...base,
        result: check.slow ? 'slow' : 'ok',
        latency_ms: check.latencyMs,
        lines: check.slow
          ? [slowModelWarning(check.latencyMs)]
          : [`The local model answered one word in ${check.latencyMs} ms, fast enough for calls.`],
      };
    }
    const lines = {
      none: [`${slug} has no model; choose one with cardea settings wizard ${slug} llm.`],
      hosted: [`${adapter} is a hosted model: it is not timed here; cardea adapters check ${slug} llm checks its key.`],
      failed: [`The check call failed: ${'message' in check ? check.message : 'no answer'}.`],
    }[check.reason];
    return { ...base, result: check.reason, lines };
  },
};

export const WHERE_OPERATIONS = [
  hostQuote,
  hostRent,
  hostRelease,
  hostInspect,
  whereShowOperation,
  whereServiceInstallOperation,
  whereServiceRemoveOperation,
  whereMoveOperation,
  whereReceiveOperation,
  whereModelCheckOperation,
] as const;
