// The storage operations (PANT-2887): the backups the install storage adapter holds, a backup now,
// and connecting encrypted off-site backups with restic, on the CLI, the operator API and MCP.
//
// - `storage.backups` reads: restic snapshot ids or folder copy stamps, with their times.
// - `storage.backup` is approval-required: it copies every receptionist's backup and recordings
//   (never secrets.env) to the install storage adapter now, as the nightly copy does.
// - `storage.connect` is approval-required. Over the API and MCP it only creates a pending approval;
//   the repository password and bucket keys are typed by the person who approves it, at the
//   terminal (D41). No input field carries a secret.
import { z } from 'zod';
import { OperationError } from '../registry.js';
import type { ChangeBy, Operation, OperationContext, StorageServices } from '../types.js';

function storageOf(ctx: OperationContext): StorageServices {
  const storage = ctx.services.storage;
  if (storage === undefined) throw new OperationError('storage operations are not available in this process');
  return storage;
}

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

const backupsInput = z.strictObject({});

const backupsOutput = z.strictObject({
  adapter: z.string(),
  backups: z.array(z.strictObject({ id: z.string(), time: z.string() })),
});

/** Lists the backups the install storage adapter holds, newest first. */
export const storageBackupsOperation: Operation<typeof backupsInput, typeof backupsOutput> = {
  name: 'storage.backups',
  description:
    'List the backups the install storage adapter holds, newest first: restic snapshots for storage.restic, copy stamps for a folder.',
  input: backupsInput,
  output: backupsOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    try {
      return await storageOf(ctx).backups(ctx.home);
    } catch (error) {
      if (error instanceof OperationError) throw error;
      throw new OperationError((error as Error).message);
    }
  },
};

const backupInput = z.strictObject({});

const backupOutput = z.strictObject({
  stamp: z.string(),
  snapshot: z.string().optional(),
  backupsCopied: z.number().int().nonnegative(),
  recordingsCopied: z.number().int().nonnegative(),
  receptionists: z.array(z.string()),
});

/** Runs one copy to the install storage adapter now. */
export const storageBackupOperation: Operation<typeof backupInput, typeof backupOutput> = {
  name: 'storage.backup',
  description:
    'Back up every receptionist (databases, memory and recordings, never secrets) to the install storage adapter now, as the nightly backup does.',
  input: backupInput,
  output: backupOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: () => 'Back up every receptionist now, as every night. Keys are never in a backup.',
  async handler(ctx) {
    let result: Awaited<ReturnType<StorageServices['backupNow']>>;
    try {
      result = await storageOf(ctx).backupNow(ctx.home);
    } catch (error) {
      if (error instanceof OperationError) throw error;
      throw new OperationError((error as Error).message);
    }
    return {
      stamp: result.stamp,
      ...(result.snapshot === undefined ? {} : { snapshot: result.snapshot }),
      backupsCopied: result.backupsCopied,
      recordingsCopied: result.recordingsCopied,
      receptionists: [...result.receptionists],
    };
  },
};

const connectInput = z.strictObject({
  repository: z
    .string()
    .trim()
    .min(1, 'pass the restic repository, such as gs:<bucket>:/cardea or s3:https://<endpoint>/<bucket>')
    .max(1024),
});

const connectOutput = z.strictObject({ adapter: z.string(), lines: z.array(z.string()), next: z.string() });

/** Connects encrypted off-site backups with restic. */
export const storageConnectOperation: Operation<typeof connectInput, typeof connectOutput> = {
  name: 'storage.connect',
  description:
    'Send nightly encrypted backups to a restic repository: gs:<bucket>:/<path> (Google Cloud Storage), s3:https://<endpoint>/<bucket>/<path> (Backblaze B2 or another S3-compatible bucket), rclone:<name>:<path> (Google Drive, once rclone config knows it) or sftp:<user>@<host>:<path>. The repository password and bucket keys are typed at the terminal: over the API and MCP this creates a pending approval, and the person who approves it with cardea approve types them. Never send a secret in the request.',
  input: connectInput,
  output: connectOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ repository }) =>
      `Send an encrypted backup to ${repository} every night. You type its password and keys next.`,
    scriptable: false,
  },
  terminalSecrets: ({ repository }, services) => services.storage?.secretFields(repository) ?? [],
  async handler(ctx, { repository }) {
    const result = await storageOf(ctx).connect(
      ctx.home,
      { repository, secrets: ctx.secrets ?? new Map() },
      changedBy(ctx),
    );
    if (!result.ok) throw new OperationError(result.reason);
    return { adapter: result.adapter, lines: result.lines, next: 'cardea storage backup' };
  },
};
