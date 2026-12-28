// Lifecycle operations: `receptionist.backup`, `receptionist.restore`, `receptionist.remove` (M5-11),
// and `receptionist.release`, the running service's part of a removal (PANT-2407).
// Registered in their own file per plan section 10 so wave stories do not collide.
import { z } from 'zod';
import { backupManifestSchema, backupReceptionist, restoreReceptionist } from '../../lifecycle/backup-restore.js';
import { removeReceptionist } from '../../lifecycle/remove.js';
import { drainThroughService } from '../../lifecycle/service-drain.js';
import { buildErasureStatement } from '../../lifecycle/statement.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { type Operation, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { byName, receptionistNames } from './plain-words.js';

const statementSchema = z.strictObject({
  erased: z.array(z.string()),
  notErased: z.array(z.string()),
  summary: z.string(),
});

const backupInput = z.strictObject({
  slug: slugField,
  to: z.string().trim().min(1, 'pass --to <dir> for the backup destination'),
});

const backupOutput = z.strictObject({
  slug: z.string(),
  backupDir: z.string(),
  manifest: backupManifestSchema,
  statement: statementSchema,
});

/** Backs up one receptionist consistently using VACUUM INTO, without secrets. */
export const receptionistBackupOperation: Operation<typeof backupInput, typeof backupOutput> = {
  name: 'receptionist.backup',
  description: 'Back up a receptionist database, adapter files and manifest without secrets.',
  input: backupInput,
  output: backupOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(
    ({ slug, to }: z.infer<typeof backupInput>) => `Back up ${slug} to the folder ${to}, without its keys.`,
  ),
  async handler(ctx, input) {
    const result = await backupReceptionist(ctx.home, {
      slug: input.slug,
      to: input.to,
      via: surfaceOf(ctx),
      ...(ctx.services.wizard?.registry ? { adapterRegistry: ctx.services.wizard.registry } : {}),
    });
    if (!result.ok) throw new OperationError(result.reason);
    return {
      slug: result.slug,
      backupDir: result.backupDir,
      manifest: result.manifest,
      statement: {
        erased: [...result.statement.erased],
        notErased: [...result.statement.notErased],
        summary: result.statement.text,
      },
    };
  },
};

const restoreInput = z.strictObject({
  from: z.string().trim().min(1, 'pass --from <backup-dir> for the backup to restore'),
  as: slugField.optional(),
});

const restoreOutput = z.strictObject({
  slug: z.string(),
  state: z.literal('blocked'),
  requiredSecrets: z.array(z.string()),
  next: z.string(),
});

/** Restores a receptionist from a backup directory, leaving it blocked until doctor passes. */
export const receptionistRestoreOperation: Operation<typeof restoreInput, typeof restoreOutput> = {
  name: 'receptionist.restore',
  description: 'Restore a receptionist from a backup directory and leave it blocked until doctor passes.',
  input: restoreInput,
  output: restoreOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: ({ from }) =>
    `Bring a receptionist back from the backup in ${from}. It stays off until its keys are typed in and the check passes.`,
  async handler(ctx, input) {
    const result = await restoreReceptionist(ctx.home, {
      from: input.from,
      ...(input.as !== undefined ? { asSlug: input.as } : {}),
      via: surfaceOf(ctx),
      actor: ctx.actor,
    });
    if (!result.ok) throw new OperationError(result.reason);
    return {
      slug: result.slug,
      state: result.state,
      requiredSecrets: [...result.requiredSecrets],
      next: result.next,
    };
  },
};

/** A CLI option arrives as text; a whole number written in digits is read as that number. */
const digits = (value: unknown) => (typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : value);

const removeInput = z.strictObject({
  slug: slugField,
  backupTo: z.string().trim().min(1).optional(),
  now: z.boolean().optional(),
  drainSeconds: z.preprocess(digits, z.number().int().nonnegative().max(3600)).optional(),
  purgeSecrets: z.boolean().optional(),
});

const removeOutput = z.strictObject({
  slug: z.string(),
  counts: z.strictObject({
    calls: z.number().int().nonnegative(),
    messages: z.number().int().nonnegative(),
    turns: z.number().int().nonnegative(),
    events: z.number().int().nonnegative(),
  }),
  providerRecordings: z.number().int().nonnegative(),
  routeBindingsRemoved: z.number().int().nonnegative(),
  /** Rows of this receptionist erased from the install contacts outbox. */
  contactProposalsRemoved: z.number().int().nonnegative(),
  secretsPurged: z.array(z.string()),
  secretsKept: z.array(z.string()),
  /** Calls that were in progress when the removal began and whose record was not in the file when it was deleted. */
  callsNotKept: z.array(z.string()),
  backupDir: z.string().optional(),
  statement: statementSchema,
});

/** What removing it erases and keeps. `called` is its name on an approval; the terminal asks for the short name. */
const removeText = (input: Pick<z.infer<typeof removeInput>, 'slug'>, called?: string): string => {
  const statement = buildErasureStatement({
    slug: input.slug,
    providerRecordingsCount: 0,
    secretsPurged: [],
    secretsKept: [],
  });
  return called === undefined
    ? `Remove receptionist ${input.slug} (type the slug "${input.slug}" to confirm).\n${statement.text}`
    : `Remove ${called} for good.\n${statement.text}`;
};

/** Removes a receptionist safely while the service runs, printing what is and is not erased. */
export const receptionistRemoveOperation: Operation<typeof removeInput, typeof removeOutput> = {
  name: 'receptionist.remove',
  description: 'Remove a receptionist, drain live sessions, delete its files and record a tombstone.',
  input: removeInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: async (input, check) =>
    removeText(input, (await receptionistNames(check, [input.slug]))(input.slug)),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: (input) => removeText(input),
  },
  async handler(ctx, input) {
    const result = await removeReceptionist(ctx.home, {
      slug: input.slug,
      via: surfaceOf(ctx),
      ...(input.backupTo !== undefined ? { backupTo: input.backupTo } : {}),
      ...(input.now !== undefined ? { now: input.now } : {}),
      ...(input.drainSeconds !== undefined ? { drainSeconds: input.drainSeconds } : {}),
      ...(input.purgeSecrets !== undefined ? { purgeSecrets: input.purgeSecrets } : {}),
      ...(ctx.services.wizard?.registry ? { adapterRegistry: ctx.services.wizard.registry } : {}),
      hooks: {
        // The calls are in the running service, not in this process: it refuses new ones, lets these
        // end and writes their records before anything here is deleted. With no service running
        // there are none.
        async drainSessions(opts) {
          try {
            return await drainThroughService(ctx.home, opts);
          } catch (error) {
            throw new OperationError(
              `${error instanceof Error ? error.message : String(error)} Nothing was deleted; ${input.slug} stays in the state removing. Run the command again to finish.`,
            );
          }
        },
      },
    });
    if (!result.ok) throw new OperationError(result.reason);
    return {
      slug: result.slug,
      counts: result.counts,
      providerRecordings: result.providerRecordings,
      routeBindingsRemoved: result.routeBindingsRemoved,
      contactProposalsRemoved: result.contactProposalsRemoved,
      secretsPurged: result.secretsPurged,
      secretsKept: result.secretsKept,
      callsNotKept: result.callsNotKept,
      ...(result.backupDir !== undefined ? { backupDir: result.backupDir } : {}),
      statement: {
        erased: [...result.statement.erased],
        notErased: [...result.statement.notErased],
        summary: result.statement.text,
      },
    };
  },
};

const releaseInput = z.strictObject({
  slug: slugField,
  step: z.enum(['refuse', 'finish']),
  /** With `refuse`: how long to wait for the calls in progress to end before answering. */
  wait_ms: z.number().int().nonnegative().max(20_000).optional(),
});

const releaseOutput = z.strictObject({
  slug: z.string(),
  step: z.enum(['refuse', 'finish']),
  /** Calls still in progress when this answered; none after `finish`. */
  live: z.number().int().nonnegative(),
  /** After `finish`: every session that was in progress since the removal began. */
  sessions: z.array(z.string()),
});

/**
 * The running service's part of `receptionist.remove` (PANT-2407). The removal runs in the CLI
 * process and the calls are in the service, so the removal calls this on the operator API before it
 * deletes anything. It does nothing for a receptionist that is not already being removed.
 */
export const receptionistReleaseOperation: Operation<typeof releaseInput, typeof releaseOutput> = {
  name: 'receptionist.release',
  description:
    'Used by receptionist.remove: the running service refuses new calls for a receptionist that is being removed, then ends its live calls with the closing line and closes its files.',
  input: releaseInput,
  output: releaseOutput,
  surfaces: { cli: false, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  async handler(ctx, { slug, step, wait_ms }) {
    const removal = ctx.services.liveRemoval;
    if (removal === undefined) {
      throw new OperationError('Only the running Cardea service holds live calls to release; this process runs none.');
    }
    if (step === 'refuse') {
      const refused = await removal.refuse(ctx.home, slug, wait_ms ?? 0);
      if (!refused.ok) throw new RefusedOperationError(refused.reason);
      return { slug, step, live: refused.live, sessions: [] };
    }
    const finished = await removal.finish(ctx.home, slug, {
      via: ctx.via,
      ...(ctx.tokenId === undefined ? {} : { tokenId: ctx.tokenId }),
      ...(ctx.client === undefined ? {} : { client: ctx.client }),
    });
    if (!finished.ok) throw new RefusedOperationError(finished.reason);
    return { slug, step, live: 0, sessions: finished.sessions };
  },
};
