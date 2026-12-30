// `cardea update …`: thin wrappers over the update operations (PANT-3318); no logic here.

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  updateApplyOperation,
  updateAutoOperation,
  updateCheckOperation,
  updateMigrateOperation,
  updateModeOperation,
  updatePendingOperation,
  updateQuietOperation,
  updateSendOperation,
  updateSourceOperation,
  updateWindowOperation,
} from '../../operations/ops/update.js';

export function registerCommands(program: Command): void {
  const update = program
    .command('update')
    .description('Check for, verify and install new Cardea releases, here or on a server set up by cardea where move.');
  const host = {
    flags: '--host <host>',
    field: 'host',
    description: 'a server set up by cardea where move: a name from your SSH config or user@host',
  };
  registerOperationCommand(update, updateCheckOperation, { name: 'check', options: [host] });
  registerOperationCommand(update, updateApplyOperation, {
    name: 'apply',
    options: [
      host,
      {
        flags: '--confirmation <digest>',
        field: 'confirmation',
        description: 'confirm the exact release explained by cardea update check',
      },
    ],
  });
  registerOperationCommand(update, updateModeOperation, {
    name: 'mode',
    arguments: [{ name: 'mode', field: 'mode', description: 'off, notify or auto' }],
  });
  registerOperationCommand(update, updateWindowOperation, {
    name: 'window',
    arguments: [{ name: 'minutes', field: 'minutes', description: 'minutes before a scheduled meeting' }],
  });
  registerOperationCommand(update, updateSourceOperation, {
    name: 'source',
    arguments: [{ name: 'source', field: 'source', description: 'github:<owner>/<repo> or folder:<absolute path>' }],
  });
  registerOperationCommand(update, updateSendOperation, {
    name: 'send',
    arguments: [{ name: 'server', field: 'host', description: host.description }],
    options: [
      {
        flags: '--from <folder>',
        field: 'from',
        description: "the folder holding the signed release (default: this install's folder: update source)",
      },
    ],
    // A refused release leaves 1, so scripts/release-sign.mjs --send can tell it did not land.
    exitCode: (output) => ((output as { outcome: string }).outcome === 'refused' ? 1 : 0),
  });
  registerOperationCommand(update, updateQuietOperation, { name: 'quiet' });
  registerOperationCommand(update, updatePendingOperation, { name: 'pending' });
  registerOperationCommand(update, updateMigrateOperation, { name: 'migrate' });
  registerOperationCommand(update, updateAutoOperation, { name: 'auto' });
}
