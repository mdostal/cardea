// `cardea drive …` (PANT-5011): thin wrappers over the owner's Drive operations; no logic here but how a file is
// printed. File names and text are the owner's data, printed inert.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  driveConnectOperation,
  driveDisconnectOperation,
  driveFilesOperation,
  driveReadOperation,
  driveStatusOperation,
} from '../../operations/ops/drive.js';
import { inert } from '../output.js';

/** The text of a read as it was, then where the next part starts. */
export function printDriveRead(output: unknown): string {
  const read = output as { parts: string[]; next_from: number | null; truncated: boolean; file_id: string };
  const text = read.parts.join('');
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  if (read.next_from !== null)
    lines.push('', `More: cardea drive read ${inert(read.file_id)} --from ${read.next_from}`);
  else if (read.truncated) lines.push('', 'The file is longer than Cardea reads; the rest is left out.');
  return `${lines.map(inert).join('\n')}\n`;
}

export function printDriveFiles(output: unknown): string {
  const list = output as { files: { id: string; name: string; modified: string | null }[] };
  if (list.files.length === 0) return 'No files in the chosen folders.\n';
  return `${list.files.map((file) => `${file.id}  ${inert(file.name)}${file.modified ? `  ${file.modified}` : ''}`).join('\n')}\n`;
}

export function registerCommands(program: Command): void {
  const drive = program
    .command('drive')
    .description("The owner's Google Drive, read-only and limited to the folders you choose; never a caller's.");
  registerOperationCommand(drive, driveStatusOperation, { name: 'status' });
  registerOperationCommand(drive, driveConnectOperation, { name: 'connect' });
  registerOperationCommand(drive, driveFilesOperation, {
    name: 'files',
    arguments: [{ name: 'words', field: 'words', description: 'words the file name holds (optional)', optional: true }],
    print: printDriveFiles,
    envelopeJson: true,
  });
  registerOperationCommand(drive, driveReadOperation, {
    name: 'read',
    arguments: [{ name: 'file-id', field: 'file_id', description: 'the file id from cardea drive files' }],
    options: [
      {
        flags: '--from <n>',
        field: 'from',
        description: 'the character to start at',
        parse: (value: string) => Number(value),
      },
    ],
    print: printDriveRead,
    envelopeJson: true,
  });
  registerOperationCommand(drive, driveDisconnectOperation, { name: 'disconnect' });
}
