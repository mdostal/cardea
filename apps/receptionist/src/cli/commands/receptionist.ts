// `cardea receptionist add` and `cardea receptionist list`: thin wrappers over their operations; no
// logic here. The flags of `add` map to answers of the setup wizard; without --yes the terminal asks
// for the rest.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { receptionistAddOperation, receptionistListOperation } from '../../operations/ops/receptionist.js';
import { SETUP_OPTIONS } from '../../operations/ops/setup.js';

export function registerCommands(program: Command): void {
  const receptionist = program.command('receptionist').description('Add and list the receptionists of the instance.');
  registerOperationCommand(receptionist, receptionistAddOperation, {
    name: 'add',
    arguments: [{ name: 'slug', field: 'slug', description: 'the slug of the new receptionist' }],
    options: SETUP_OPTIONS,
  });
  registerOperationCommand(receptionist, receptionistListOperation, { name: 'list' });
}
