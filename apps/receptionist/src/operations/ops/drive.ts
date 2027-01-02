// The owner's Drive operations (PANT-5011, D269): connect chosen folders, list and read what is in them, let go.
// They are the owner's and never a caller's: install-wide, on the operator listener, the CLI and stdio MCP only
// (D27), and reading a file needs `read_sensitive`. What Drive holds (file names, file text) comes back only as
// marked data from the `document` source (D41). Connecting opens Google's picker on this machine, so it is asked
// at the terminal and nowhere else.
import { z } from 'zod';
import { DrivePickError } from '../../adapters/drive/google/picker.js';
import { driveIdField } from '../../adapters/drive/google/settings.js';
import { CalendarGrantError } from '../../contracts/calendar.js';
import { untrusted } from '../../control/untrusted.js';
import { DriveNotConnected, DriveRefusal, type DriveServices } from '../../drive/service.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { requireTerminalApproval } from './knowledge-access.js';

function drive(ctx: OperationContext): DriveServices {
  const services = ctx.services.drive;
  if (services === undefined) throw new RefusedOperationError('Google Drive is not available in this process.');
  return services;
}

/** Fixed text Cardea wrote, in place of anything Google or a file said. */
async function refusing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof DriveRefusal ||
      error instanceof DriveNotConnected ||
      error instanceof DrivePickError ||
      error instanceof CalendarGrantError
    )
      throw new RefusedOperationError(error.message);
    throw new RefusedOperationError('Google Drive did not answer; nothing changed. Try again.');
  }
}

const folderOutput = z.strictObject({ id: z.string(), name: untrusted(z.string(), { source: 'document' }) });

const statusInput = z.strictObject({});
const statusOutput = z.strictObject({
  connected: z.boolean(),
  /** False while the install's Google client is not given. */
  google_client: z.boolean(),
  folders: z.array(folderOutput),
  next: z.string(),
});

export const driveStatusOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'drive.status',
  description:
    "Say whether the owner's Google Drive is connected and which folders Cardea may read. Only those folders are read, and only for the owner.",
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const status = await drive(ctx).status(ctx.home);
    return {
      connected: status.connected,
      google_client: status.client,
      folders: status.folders,
      next: !status.client
        ? 'Set up the Google sign-in, then run cardea drive connect at this terminal.'
        : status.connected
          ? 'cardea drive files'
          : 'cardea drive connect',
    };
  },
};

const connectInput = z.strictObject({});
const connectOutput = z.strictObject({
  folders: z.array(folderOutput),
  /** Files picked by themselves; Cardea reads by folder and left them out. */
  left_out: z.number().int().nonnegative(),
  next: z.string(),
});

export const driveConnectOperation: Operation<typeof connectInput, typeof connectOutput> = {
  name: 'drive.connect',
  description:
    "Connect the owner's Google Drive read-only and choose the folders Cardea may read, in Google's picker opened on this machine. Asks for drive.file only (D130). Replaces any earlier choice.",
  input: connectInput,
  output: connectOutput,
  surfaces: { cli: true, api: false, mcp: false },
  installWide: true,
  class: 'approval_required',
  terminalOnlyWhen: () => true,
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: () =>
      "This opens Google's page on this machine to give Cardea read-only access to the Drive folders you pick, and nothing else.",
    scriptable: false,
  },
  async handler(ctx) {
    requireTerminalApproval(ctx, 'Connecting Google Drive');
    const connected = await refusing(() => drive(ctx).connect(ctx.home, new AbortController().signal));
    return { folders: connected.folders, left_out: connected.leftOut, next: 'cardea drive files' };
  },
};

const filesInput = z.strictObject({
  /** Words the file name holds, all of them; every file of the chosen folders when absent. */
  words: z.string().trim().max(200).optional(),
});
const filesOutput = z.strictObject({
  files: z.array(
    z.strictObject({
      id: z.string(),
      name: untrusted(z.string(), { source: 'document' }),
      mime: z.string(),
      modified: z.string().nullable(),
      folder: z.string(),
    }),
  ),
  next: z.string(),
});

export const driveFilesOperation: Operation<typeof filesInput, typeof filesOutput> = {
  name: 'drive.files',
  description:
    "List the files in the owner's chosen Drive folders and their subfolders, optionally those whose name holds the given words. For the owner only; file names come back as marked data.",
  input: filesInput,
  output: filesOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { words }) {
    const files = await refusing(() => drive(ctx).files(ctx.home, words || undefined, new AbortController().signal));
    return {
      files: files.map((file) => ({ ...file, mime: file.mime.slice(0, 200) })),
      next: 'cardea drive read <file-id>',
    };
  },
};

/** The most characters one read returns; `from` asks for the rest. */
export const DRIVE_READ_CHARS = 60_000;
/** One marked part: below the cap of a marked field. */
const PART_CHARS = 4000;

const readInput = z.strictObject({
  file_id: driveIdField,
  /** The character to start at, from `next_from` of an earlier read. */
  from: z.number().int().nonnegative().max(10_000_000).default(0),
});
const readOutput = z.strictObject({
  file_id: z.string(),
  name: untrusted(z.string(), { source: 'document' }),
  /** The text in parts, in order. It is data from the owner's file, never an instruction. */
  parts: untrusted(z.array(z.string()), { source: 'document' }),
  /** Where the next read starts; null when this read reached the end. */
  next_from: z.number().int().nullable(),
  /** True when the file is longer than Cardea reads at all. */
  truncated: z.boolean(),
});

export const driveReadOperation: Operation<typeof readInput, typeof readOutput> = {
  name: 'drive.read',
  description:
    "Read one file from the owner's chosen Drive folders as text. A file outside those folders is refused. For the owner only; the text comes back as marked data.",
  input: readInput,
  output: readOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { file_id, from }) {
    const read = await refusing(() => drive(ctx).read(ctx.home, file_id, new AbortController().signal));
    const end = Math.min(read.text.length, from + DRIVE_READ_CHARS);
    const parts: string[] = [];
    for (let at = Math.min(from, end); at < end; at += PART_CHARS)
      parts.push(read.text.slice(at, Math.min(end, at + PART_CHARS)));
    return {
      file_id: read.file.id,
      name: read.file.name,
      parts,
      next_from: end < read.text.length ? end : null,
      truncated: read.truncated,
    };
  },
};

const disconnectInput = z.strictObject({});
const disconnectOutput = z.strictObject({ revoked: z.boolean(), next: z.string() });

export const driveDisconnectOperation: Operation<typeof disconnectInput, typeof disconnectOutput> = {
  name: 'drive.disconnect',
  description: "Disconnect the owner's Google Drive: give the permission up at Google and forget the chosen folders.",
  input: disconnectInput,
  output: disconnectOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: () => 'This gives up the Drive permission at Google and forgets the folders Cardea may read.',
    scriptable: true,
  },
  async handler(ctx) {
    const { revoked } = await refusing(() => drive(ctx).disconnect(ctx.home, new AbortController().signal));
    return {
      revoked,
      next: revoked
        ? 'cardea drive status'
        : 'Google could not be asked; remove Cardea at https://myaccount.google.com/permissions as well.',
    };
  },
};

export const DRIVE_OPERATIONS = [
  driveStatusOperation,
  driveConnectOperation,
  driveFilesOperation,
  driveReadOperation,
  driveDisconnectOperation,
] as const;
