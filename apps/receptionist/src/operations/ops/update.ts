// The update operations (PANT-3318): Cardea checks for, verifies and installs its own new releases,
// on the CLI, the operator API and MCP (D27).
//
// - `update.check` reads the running version and the newest verified-or-not release of the source.
// - `update.apply` installs the newest release: databases backed up, the new code built beside the
//   old, migrations run, the service restarted and its health checked; any failed step puts back the
//   old code and the old databases. Only a release signed by a key in release-keys/ is installed.
// - `update.mode` off | notify | auto. auto is approval-required: over the API and MCP it only
//   creates a pending approval, and it takes effect when a person approves it at the terminal (D41).
// - `update.window` how long before a scheduled meeting auto never restarts; shortening it is approval-required.
// - `update.source` is approval-required: the read-only token of a private repository is typed at the terminal.
// - `update.send` copies the newest signed release of a folder here into the release folder of a server set
//   up by cardea where move (PANT-3687), checked there on arrival; the server's own timer installs it.
// - `update.quiet` reads whether a restart now would interrupt anything.
// - `update.pending` reads whether the running service waits to restart on a program scripts/install put
//   in its place, and why (PANT-3605); the page shows it.
// - `update.migrate` and `update.auto` are what an update and the hourly timer run; update.auto is
//   approval-required, so it never runs inside the service it may stop.
import { z } from 'zod';
import { APPLY_OUTCOMES } from '../../update/engine.js';
import { readRestartPending } from '../../update/new-install.js';
import { SEND_OUTCOMES } from '../../update/send.js';
import { MEETING_WINDOW_MINUTES, UPDATE_MODES, UPDATE_TOKEN_NAME, type UpdateServices } from '../../update/services.js';
import { parseSource } from '../../update/source.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext } from '../types.js';

function updateOf(ctx: Pick<OperationContext, 'services'>): UpdateServices {
  const update = ctx.services.update;
  if (update === undefined) throw new OperationError('update operations are not available in this process');
  return update;
}

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

async function plainly<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError((error as Error).message);
  }
}

const host = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9_.@:-]+$/, 'pass an SSH host: a name from your SSH config or user@host')
  .refine((value) => !value.startsWith('-'), 'an SSH host never starts with "-"')
  .optional();

const checkInput = z.strictObject({ host });
const checkOutput = z.strictObject({
  details: z
    .strictObject({
      summary: z.string(),
      kind: z.enum(['easy', 'breaking']),
      warnings: z.array(z.string()),
      confirmation: z.string().optional(),
    })
    .optional(),
  where: z.string(),
  running: z.string(),
  latest: z.string().nullable(),
  newer: z.boolean(),
  source: z.string(),
  mode: z.enum(UPDATE_MODES),
  next: z.string().optional(),
});

export const updateCheckOperation: Operation<typeof checkInput, typeof checkOutput> = {
  name: 'update.check',
  description:
    'Show the Cardea version running here (or on a server set up by cardea where move, with host) and the newest release of the update source.',
  input: checkInput,
  output: checkOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, input) {
    const result = await plainly(() => updateOf(ctx).check(ctx.home, input));
    return {
      ...result,
      ...(result.newer
        ? {
            next: `cardea update apply${input.host ? ` --host ${input.host}` : ''}${result.details?.confirmation ? ` --confirmation ${result.details.confirmation}` : ''}`,
          }
        : {}),
    };
  },
};

const applyInput = z.strictObject({
  host,
  confirmation: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const applyOutput = z.strictObject({
  outcome: z.enum(APPLY_OUTCOMES),
  from: z.string(),
  to: z.string().optional(),
  reason: z.string().optional(),
  lines: z.array(z.string()),
});

export const updateApplyOperation: Operation<typeof applyInput, typeof applyOutput> = {
  name: 'update.apply',
  description:
    'Install the newest verified release: back up the databases, build the new version beside the old one, stop the service, run the migrations, start it and wait for its health check. If any step fails the old code and the old databases are put back. A release not signed by a trusted key is refused. Restarts the service, never while a call is live or a meeting is held (checked again right before the stop); over the API and MCP it creates a pending approval.',
  input: applyInput,
  output: applyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ host: on }) =>
      `Install the newest Cardea release ${on ? `on ${on}` : 'on this machine'}: the service restarts, once no call is live and no meeting is held.`,
    scriptable: true,
  },
  async handler(ctx, input) {
    const result = await plainly(() => updateOf(ctx).apply(ctx.home, input));
    return {
      outcome: result.outcome,
      from: result.from,
      ...(result.to === undefined ? {} : { to: result.to }),
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      lines: result.lines,
    };
  },
};

const settingsOutput = z.strictObject({
  mode: z.enum(UPDATE_MODES),
  source: z.string(),
  meetingWindowMinutes: z.number().int(),
  tokenStored: z.boolean(),
  available: z.string().optional(),
  failed: z.string().optional(),
  lines: z.array(z.string()).optional(),
});

const modeInput = z.strictObject({ mode: z.enum(UPDATE_MODES) });

export const updateModeOperation: Operation<typeof modeInput, typeof settingsOutput> = {
  name: 'update.mode',
  description:
    'Choose how Cardea updates itself: off (default; only cardea update apply), notify (checks hourly and says so in update.check) or auto (installs each verified release, never during a call or inside the window before a scheduled meeting). auto needs approval at the terminal: over the API and MCP it creates a pending approval.',
  input: modeInput,
  output: settingsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  approvalRequiredWhen: ({ mode }) => mode === 'auto',
  approvalRequiredWhenLabel: 'mode=auto',
  confirm: {
    required: () => true,
    describe: ({ mode }) =>
      mode === 'auto'
        ? 'Let Cardea install each new verified release by itself, restarting its service when no call is live and no meeting is near.'
        : mode === 'notify'
          ? 'Let Cardea check for a new release every hour and only say so: it installs nothing by itself.'
          : 'Stop Cardea checking for updates by itself.',
    // auto needs a person at the terminal (D41); notify and off may come from a script.
    scriptable: ({ mode }) => mode !== 'auto',
  },
  async handler(ctx, { mode }) {
    return plainly(async () => {
      const { lines } = await updateOf(ctx).setMode(ctx.home, mode, changedBy(ctx));
      return { ...(await updateOf(ctx).settings(ctx.home)), lines };
    });
  },
};

const windowInput = z.strictObject({
  minutes: z.coerce.number().int().min(MEETING_WINDOW_MINUTES.min).max(MEETING_WINDOW_MINUTES.max),
});

export const updateWindowOperation: Operation<typeof windowInput, typeof settingsOutput> = {
  name: 'update.window',
  description:
    'How many minutes before a scheduled meeting auto never restarts Cardea (default 60, 0 to 1440). Shortening it needs approval at the terminal.',
  input: windowInput,
  output: settingsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  approvalRequiredWhen: async ({ minutes }, check) => {
    if (check === undefined) return true;
    return minutes < (await updateOf(check).settings(check.home)).meetingWindowMinutes;
  },
  approvalRequiredWhenLabel: 'minutes=<fewer than now>',
  confirm: {
    required: () => true,
    describe: ({ minutes }) =>
      `Let an update restart Cardea up to ${minutes} minutes before a meeting (usually ${MEETING_WINDOW_MINUTES.default}).`,
    // A window shorter than the default needs a person at the terminal; a longer one may come from a script.
    scriptable: ({ minutes }) => minutes >= MEETING_WINDOW_MINUTES.default,
  },
  async handler(ctx, { minutes }) {
    return plainly(async () => {
      const update = updateOf(ctx);
      const before = (await update.settings(ctx.home)).meetingWindowMinutes;
      // Over the API and MCP a shorter window only creates a pending approval; this is the backstop.
      if (minutes < before && ctx.via !== 'cli') {
        throw new OperationError(
          'shortening the meeting window takes effect only when a person approves it at the terminal',
        );
      }
      return update.setWindow(ctx.home, minutes, changedBy(ctx));
    });
  },
};

const sourceInput = z.strictObject({
  source: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .refine((value) => {
      try {
        parseSource(value);
        return true;
      } catch {
        return false;
      }
    }, 'pass github:<owner>/<repo> (its release tags) or folder:<absolute path>'),
});

export const updateSourceOperation: Operation<typeof sourceInput, typeof settingsOutput> = {
  name: 'update.source',
  description:
    'Where Cardea looks for releases: github:<owner>/<repo> (default github:mdostal/cardea, its release tags) or folder:<absolute path>. For a private repository a read-only token is typed at the terminal and never shown: over the API and MCP this creates a pending approval. Never send a token in the request.',
  input: sourceInput,
  output: settingsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ source }) =>
      `Take Cardea releases from ${source}${source.startsWith('github:') ? ': for a private repository, type a read-only token next (leave it empty for a public one)' : ''}.`,
    scriptable: false,
  },
  terminalSecrets: ({ source }) =>
    source.trim().startsWith('github:')
      ? [
          {
            name: UPDATE_TOKEN_NAME,
            label: 'Read-only GitHub token (contents: read), empty for a public repository',
            required: false,
          },
        ]
      : [],
  terminalHelp: ({ source }) =>
    source.trim().startsWith('github:')
      ? 'Create a fine-grained token on GitHub limited to this repository with Contents: read-only. It is stored with the install secrets and never printed.'
      : undefined,
  async handler(ctx, { source }) {
    return plainly(() => {
      const token = ctx.secrets?.get(UPDATE_TOKEN_NAME);
      const typed = token !== undefined && token.reveal() !== '';
      return updateOf(ctx).setSource(ctx.home, { source, ...(typed ? { token } : {}) }, changedBy(ctx));
    });
  },
};

const sendInput = z.strictObject({
  host: host.unwrap(),
  from: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .refine((value) => value.startsWith('/') && !value.includes('\0'), 'pass an absolute folder path')
    .optional(),
});
const sendOutput = z.strictObject({
  outcome: z.enum(SEND_OUTCOMES),
  host: z.string(),
  folder: z.string().optional(),
  version: z.string().optional(),
  reason: z.string().optional(),
  lines: z.array(z.string()),
});

export const updateSendOperation: Operation<typeof sendInput, typeof sendOutput> = {
  name: 'update.send',
  description:
    "Copy the newest signed release of a folder here (from, default this install's folder: update source) into the release folder of a server set up by cardea where move, for a server whose update source is a folder because the repository is private. The release is checked here, then again on the server against its own keys before it is moved in; an unsigned or damaged one is refused and the server's folder is left as it was. A server that already has or runs a newer release is never given an older one. Nothing restarts: the server's own hourly timer (update.mode auto) or cardea update apply --host installs it.",
  input: sendInput,
  output: sendOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ host: to, from }) =>
      `Copy the newest signed Cardea release ${from ? `in ${from}` : 'of the update folder here'} to the release folder of ${to}; it installs it by itself or when you run cardea update apply --host ${to}.`,
    scriptable: true,
  },
  async handler(ctx, input) {
    const result = await plainly(() =>
      updateOf(ctx).send(ctx.home, { host: input.host, ...(input.from === undefined ? {} : { from: input.from }) }),
    );
    return {
      outcome: result.outcome,
      host: result.host,
      ...(result.folder === undefined ? {} : { folder: result.folder }),
      ...(result.version === undefined ? {} : { version: result.version }),
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      lines: result.lines,
    };
  },
};

const emptyInput = z.strictObject({});

const quietOutput = z.strictObject({
  quiet: z.boolean(),
  reason: z.string().optional(),
  liveCalls: z.number().int(),
  meetingsInProgress: z.number().int(),
  nextMeetingAt: z.string().optional(),
  windowMinutes: z.number().int(),
  /** Receptionists whose database could not be opened, so a meeting there is not ruled out. */
  unreadable: z.array(z.string()).optional(),
});

export const updateQuietOperation: Operation<typeof emptyInput, typeof quietOutput> = {
  name: 'update.quiet',
  description:
    'Whether auto may restart Cardea now: no call is live, no meeting is in progress and none starts inside the meeting window.',
  input: emptyInput,
  output: quietOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const report = await plainly(() => updateOf(ctx).quiet(ctx.home));
    return {
      quiet: report.quiet,
      ...(report.quiet ? {} : { reason: report.reason }),
      liveCalls: report.facts.liveCalls,
      meetingsInProgress: report.facts.meetingsInProgress,
      ...(report.facts.nextMeetingAt === undefined
        ? {}
        : { nextMeetingAt: new Date(report.facts.nextMeetingAt).toISOString() }),
      windowMinutes: report.windowMinutes,
      ...(report.facts.unreadable === undefined ? {} : { unreadable: report.facts.unreadable }),
    };
  },
};

const pendingOutput = z.strictObject({
  pending: z.boolean(),
  /** The version the service runs, and the one installed beside it. */
  running: z.string().optional(),
  installed: z.string().optional(),
  /** Why it has not restarted yet; absent while it restarts. */
  reason: z.string().optional(),
  since: z.string().optional(),
});

export const updatePendingOperation: Operation<typeof emptyInput, typeof pendingOutput> = {
  name: 'update.pending',
  description:
    'Whether the running Cardea waits to restart on a newer version installed beside it, and why: it restarts once no call is live and no meeting is in progress.',
  input: emptyInput,
  output: pendingOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const pending = readRestartPending(ctx.home);
    if (pending === undefined) return { pending: false };
    return {
      pending: true,
      running: pending.running,
      installed: pending.installed,
      ...(pending.reason === undefined ? {} : { reason: pending.reason }),
      since: pending.since,
    };
  },
};

const migrateOutput = z.strictObject({
  migrated: z.array(z.string()),
  failed: z.array(z.strictObject({ database: z.string(), reason: z.string() })),
});

export const updateMigrateOperation: Operation<typeof emptyInput, typeof migrateOutput> = {
  name: 'update.migrate',
  description:
    'Bring every database of this home up to this version, as an update does after it stops the service. Fails when one cannot be migrated.',
  input: emptyInput,
  output: migrateOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  async handler(ctx) {
    const report = await plainly(() => updateOf(ctx).migrate(ctx.home));
    if (report.failed.length > 0) {
      throw new OperationError(
        `could not migrate ${report.failed.map((f) => `${f.database} (${f.reason})`).join(', ')}`.slice(0, 2000),
      );
    }
    return { migrated: report.migrated, failed: [] };
  },
};

const autoOutput = z.strictObject({
  mode: z.enum(UPDATE_MODES),
  outcome: applyOutput.shape.outcome.optional(),
  lines: z.array(z.string()),
});

export const updateAutoOperation: Operation<typeof emptyInput, typeof autoOutput> = {
  name: 'update.auto',
  description:
    'What the hourly update timer runs: nothing when update.mode is off, a check when notify, and when auto an update, only when no call is live and no meeting is near. Over the API and MCP it creates a pending approval: run inside the service, an update would stop the very process running it.',
  input: emptyInput,
  output: autoOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  // The API and MCP are served by the service an update stops; approved at the terminal, it runs there.
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: () =>
    'Look for a new Cardea release now, and install it if you let Cardea update itself. The service restarts only when no call is live and no meeting is near.',
  async handler(ctx) {
    const run = await plainly(() => updateOf(ctx).auto(ctx.home));
    return {
      mode: run.mode,
      ...(run.result === undefined ? {} : { outcome: run.result.outcome }),
      lines: run.lines,
    };
  },
};

export const UPDATE_OPERATIONS = [
  updateCheckOperation,
  updateApplyOperation,
  updateModeOperation,
  updateWindowOperation,
  updateSourceOperation,
  updateSendOperation,
  updateQuietOperation,
  updatePendingOperation,
  updateMigrateOperation,
  updateAutoOperation,
] as const;
