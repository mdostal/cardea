// `cardea receptionist add` and `cardea receptionist list`: thin wrappers over their operations; no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { receptionistAddOperation, receptionistListOperation } from '../../operations/ops/receptionist.js';

export function registerCommands(program: Command): void {
  const receptionist = program.command('receptionist').description('Add and list the receptionists of the instance.');
  registerOperationCommand(receptionist, receptionistAddOperation, {
    name: 'add',
    arguments: [{ name: 'slug', field: 'slug', description: 'the slug of the new receptionist' }],
    options: [
      { flags: '--brand <name>', field: 'brand', description: 'the name callers hear' },
      { flags: '--blurb <text>', field: 'blurb', description: 'one line on what the receptionist is for' },
    ],
  });
  registerOperationCommand(receptionist, receptionistListOperation, { name: 'list' });
}
