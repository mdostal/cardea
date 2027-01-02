// Where Cardea runs (s11-where-it-runs, D75), on the CLI, the operator API and MCP alike (D27):
//
//   where.show            the user service of this machine (read)
//   where.service.install writes and starts the user service that runs Cardea at boot (write)
//   where.service.remove  stops and removes it (write, confirmed)
//   where.move            moves a receptionist to the operator's own server over SSH (D41: approved
//                         by a person at the terminal; API and MCP only leave a pending approval)
//   where.receive         the server's side of a move: takes in the copied receptionist (D41)
//   where.pack            stops this install and writes all of it into one folder, to run somewhere else (D41)
//   where.unpack          makes this machine's install the one in such a folder (D41)
//   where.answer          says this copy answers its numbers from now on (D41)
//   where.model.check     times the receptionist's model when it runs on this machine (read)

import { z } from 'zod';
import { CALL_LATENCY_LIMIT_MS, slowModelWarning } from '../../adapters/llm/latency.js';
import { InstallMoveError } from '../../lifecycle/install-pack.js';
import type { ServerFacts } from '../../public-address/server.js';
import { sshHostProblem } from '../../where/host.js';
import { MoveError, moveSummary, REMOTE_PORT, TUNNEL_PORT } from '../../where/move.js';
import { receiveReceptionist } from '../../where/receive.js';
import { SERVICE_KINDS, ServiceError, ServiceLayoutError } from '../../where/service.js';
import type { WhereServices } from '../../where/services.js';
import { OperationError } from '../registry.js';
import { type Operation, type OperationContext, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { hostInspect, hostQuote, hostRelease, hostRent } from './host.js';
import { adapterName, byName } from './plain-words.js';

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
    if (error instanceof InstallMoveError) throw new OperationError(error.message);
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
  /** The full path of the file that defines the service; on this machine only. */
  file: z.string().optional(),
});

const keyView = z.strictObject({ receptionist: z.string(), adapter: z.string(), name: z.string() });

const showInput = z.strictObject({});
const showOutput = z.strictObject({
  place: z.literal('this machine'),
  service: serviceView.nullable(),
  /** When this install stopped answering because it moved somewhere else; null while it answers. */
  moved: z.string().nullable(),
  /** Receptionists whose numbers this copy leaves alone until `cardea where answer`. */
  held: z.array(z.string()),
  /** Names of the keys to paste again after a move; never a value. */
  keys: z.array(keyView),
  /** On a server set up by the server installer: the tunnel that reaches the private page. */
  server: z.strictObject({ tunnel: z.string(), open: z.string() }).nullable(),
  /**
   * On macOS only: the start-at-login entry the installer adds for this account, with the full path of its
   * file, whether the file is there, and the command that stops it. Cardea never writes or removes the file.
   */
  login_entry: z
    .strictObject({ name: z.string(), file: z.string(), present: z.boolean(), stop: z.string() })
    .optional(),
  next: z.string().optional(),
});

export const whereShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'where.show',
  description:
    "Show where Cardea runs: this machine's user service that starts it at boot and the path of its file (on macOS the start-at-login entry and the path of its file), whether this install answers or moved away, and which keys to paste again after a move.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const service = await where(ctx).serviceState(ctx.home);
    const standing = await where(ctx).standing(ctx.home);
    const server = where(ctx).server();
    const loginEntry = where(ctx).loginEntry();
    return {
      place: 'this machine',
      service,
      ...standing,
      server: server === undefined ? null : tunnelTo(server),
      ...(loginEntry === undefined ? {} : { login_entry: loginEntry }),
      // On a Mac the installer's start-at-login entry does this job, so no service is suggested there.
      ...(service === null && loginEntry === undefined
        ? { next: 'cardea where service install --kind systemd' }
        : standing.moved !== null || standing.held.length > 0
          ? { next: 'cardea where answer' }
          : {}),
    };
  },
};

/** The command, typed on the operator's own computer, that brings the private page of a server to it. */
export function tunnelTo(server: ServerFacts): { tunnel: string; open: string } {
  const host = server.publicIps[0] ?? '<server>';
  return {
    tunnel: `ssh -N -L ${TUNNEL_PORT}:127.0.0.1:${REMOTE_PORT} ${server.sshUser ?? 'root'}@${host}`,
    open: `http://127.0.0.1:${TUNNEL_PORT}/`,
  };
}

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
  approvalSummary: byName(
    ({ slug, host }: z.infer<typeof moveInput>) =>
      `Move ${slug} to the computer ${host}: Cardea is installed there over SSH, its settings are copied without keys, and it is started there.`,
  ),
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
  approvalSummary: ({ from }) =>
    `Take in the receptionist that was moved here, from the folder ${from}. It stays off until its keys are typed in.`,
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

const packInput = z.strictObject({
  to: z.string().trim().min(1, 'pass --to <dir>, a private folder for the copy'),
  keep: z.boolean().default(false),
});
const packOutput = z.strictObject({
  folder: z.string(),
  receptionists: z.array(z.string()),
  left: z.array(z.string()),
  keys: z.array(keyView),
  moved: z.boolean(),
  lines: z.array(z.string()),
});

export const wherePackOperation: Operation<typeof packInput, typeof packOutput> = {
  name: 'where.pack',
  description:
    'Pack this whole install to run it somewhere else: every receptionist with its knowledge, contacts and memory, the names, numbers and settings, in one folder without keys. This install then stops answering; with keep it goes on, and the copy leaves the numbers alone.',
  input: packInput,
  output: packOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ to, keep }) =>
      keep
        ? `Write a copy of this whole install into ${JSON.stringify(to)}. This one goes on answering. The folder holds callers' data and no key.`
        : `Stop this install answering and write all of it into ${JSON.stringify(to)}, to run somewhere else. The folder holds callers' data and no key.`,
    scriptable: false,
  },
  handler: (ctx, input) =>
    plainly(async () => {
      const { folder, pack } = await where(ctx).pack(ctx.home, input, { actor: ctx.actor, via: surfaceOf(ctx) });
      return {
        folder,
        receptionists: pack.receptionists.map((one) => one.slug),
        left: pack.left,
        keys: pack.keys,
        moved: pack.moved,
        lines: [
          `Copy ${folder} to the other machine and run cardea where unpack --from <folder> there.`,
          pack.moved
            ? 'This install answers nothing now. If the move does not work out, run cardea where answer here.'
            : 'This install still answers. The copy leaves the phone numbers alone.',
          ...(pack.left.length > 0 ? [`Not finished, so left here: ${pack.left.join(', ')}.`] : []),
          ...(pack.keys.length > 0 ? [`${pack.keys.length} keys are not in it; paste them on the other machine.`] : []),
          "Delete the folder on both machines when it works: it holds callers' data.",
        ],
      };
    }),
};

const unpackInput = z.strictObject({
  from: z.string().trim().min(1, 'pass --from <dir>, the folder cardea where pack named'),
});
const unpackOutput = z.strictObject({
  receptionists: z.array(z.string()),
  keys: z.array(keyView),
  answers: z.boolean(),
  set_aside: z.string().nullable(),
  lines: z.array(z.string()),
});

export const whereUnpackOperation: Operation<typeof unpackInput, typeof unpackOutput> = {
  name: 'where.unpack',
  description:
    "Make this machine's install the one in a folder written by where.pack: refused when it has other receptionists. Keys are not in the folder; it names the ones to paste again.",
  input: unpackInput,
  output: unpackOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ from }) => `Make this machine's Cardea the install packed in ${JSON.stringify(from)}.`,
    scriptable: false,
  },
  handler: (ctx, input) =>
    plainly(async () => {
      const done = await where(ctx).unpack(ctx.home, input, { actor: ctx.actor, via: surfaceOf(ctx) });
      const { keys } = await where(ctx).standing(ctx.home);
      return {
        receptionists: done.receptionists,
        keys,
        answers: done.answers,
        set_aside: done.setAside ?? null,
        lines: [
          `This machine now runs ${done.receptionists.join(', ')}.`,
          ...(keys.length > 0
            ? [
                `Paste ${keys.length === 1 ? 'one key' : `${keys.length} keys`} again: Settings, Where it runs, lists them.`,
              ]
            : []),
          done.answers
            ? 'The phone numbers come here once this machine has a public address and the phone company key: cardea public-address check.'
            : 'The other install may still answer the phone numbers, so they are left alone. When it has stopped, run cardea where answer.',
          ...(done.setAside === undefined ? [] : [`What was here before is kept in ${done.setAside}.`]),
        ],
      };
    }),
};

const answerInput = z.strictObject({});
const answerOutput = z.strictObject({ changed: z.boolean(), lines: z.array(z.string()) });

export const whereAnswerOperation: Operation<typeof answerInput, typeof answerOutput> = {
  name: 'where.answer',
  description:
    'Say that this install answers its phone numbers from now on: after a move that was called off, or when the other copy has stopped.',
  input: answerInput,
  output: answerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: () => 'Answer the phone numbers here. The other copy of this install must have stopped answering.',
    scriptable: false,
  },
  handler: (ctx) =>
    plainly(async () => {
      const done = await where(ctx).answer(ctx.home, { actor: ctx.actor, via: surfaceOf(ctx) });
      const changed = done.wasMoved || done.numbersReleased > 0;
      return {
        changed,
        lines: [
          changed ? 'This install answers its numbers from now on.' : 'This install already answered its own numbers.',
          ...(done.restarted ? ['Cardea was restarted.'] : []),
          ...(done.numbers !== undefined && done.numbers.refused > 0
            ? [`${done.numbers.refused} not connected yet: see cardea numbers list for the reason.`]
            : []),
        ],
      };
    }),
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
      hosted: [
        `${adapterName(adapter ?? '')} is a hosted model: it is not timed here; cardea adapters check ${slug} llm checks its key.`,
      ],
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
  wherePackOperation,
  whereUnpackOperation,
  whereAnswerOperation,
  whereModelCheckOperation,
] as const;
