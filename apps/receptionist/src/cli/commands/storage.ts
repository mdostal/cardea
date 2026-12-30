// `cardea storage backups|backup|connect`: thin wrappers over the storage operations (PANT-2887).
// `connect` asks for the repository password and bucket keys at the terminal.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  storageBackupOperation,
  storageBackupsOperation,
  storageConnectOperation,
} from '../../operations/ops/storage.js';

export function registerCommands(program: Command): void {
  const group = storageBackupsOperation.name.split('.')[0] as string;
  const storage = program
    .command(group)
    .description('The install storage adapter: encrypted off-site backups and the backups it holds.');
  registerOperationCommand(storage, storageBackupsOperation, { name: 'backups' });
  registerOperationCommand(storage, storageBackupOperation, { name: 'backup' });
  registerOperationCommand(storage, storageConnectOperation, {
    name: 'connect',
    arguments: [
      {
        name: 'repository',
        field: 'repository',
        description:
          'the restic repository: gs:<bucket>:/<path>, s3:https://<endpoint>/<bucket>/<path>, rclone:<name>:<path> or sftp:<user>@<host>:<path>',
      },
    ],
  });
}
