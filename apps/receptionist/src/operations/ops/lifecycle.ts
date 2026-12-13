// Lifecycle operations: `receptionist.backup`, `receptionist.restore`, `receptionist.remove` (M5-11).
// Registered in their own file per plan section 10 so wave stories do not collide.
import { z } from 'zod';
import { backupManifestSchema, backupReceptionist, restoreReceptionist } from '../../lifecycle/backup-restore.js';
import { removeReceptionist } from '../../lifecycle/remove.js';
import { buildErasureStatement } from '../../lifecycle/statement.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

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
  async handler(ctx, input) {
    const result = await backupReceptionist(ctx.home, {
      slug: input.slug,
      to: input.to,
      via: ctx.via,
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
  async handler(ctx, input) {
    const result = await restoreReceptionist(ctx.home, {
      from: input.from,
      ...(input.as !== undefined ? { asSlug: input.as } : {}),
      via: ctx.via,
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

const removeInput = z.strictObject({
  slug: slugField,
  backupTo: z.string().trim().min(1).optional(),
  now: z.boolean().optional(),
  drainSeconds: z.number().int().nonnegative().max(3600).optional(),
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
  secretsPurged: z.array(z.string()),
  secretsKept: z.array(z.string()),
  backupDir: z.string().optional(),
  statement: statementSchema,
});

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
  confirm: {
    required: () => true,
    scriptable: false,
    describe: (input) => {
      const statement = buildErasureStatement({
        slug: input.slug,
        providerRecordingsCount: 0,
        secretsPurged: [],
        secretsKept: [],
      });
      return `Remove receptionist ${input.slug} (type the slug "${input.slug}" to confirm).\n${statement.text}`;
    },
  },
  async handler(ctx, input) {
    const result = await removeReceptionist(ctx.home, {
      slug: input.slug,
      via: ctx.via,
      ...(input.backupTo !== undefined ? { backupTo: input.backupTo } : {}),
      ...(input.now !== undefined ? { now: input.now } : {}),
      ...(input.drainSeconds !== undefined ? { drainSeconds: input.drainSeconds } : {}),
      ...(input.purgeSecrets !== undefined ? { purgeSecrets: input.purgeSecrets } : {}),
      ...(ctx.services.wizard?.registry ? { adapterRegistry: ctx.services.wizard.registry } : {}),
    });
    if (!result.ok) throw new OperationError(result.reason);
    return {
      slug: result.slug,
      counts: result.counts,
      providerRecordings: result.providerRecordings,
      routeBindingsRemoved: result.routeBindingsRemoved,
      secretsPurged: result.secretsPurged,
      secretsKept: result.secretsKept,
      ...(result.backupDir !== undefined ? { backupDir: result.backupDir } : {}),
      statement: {
        erased: [...result.statement.erased],
        notErased: [...result.statement.notErased],
        summary: result.statement.text,
      },
    };
  },
};
