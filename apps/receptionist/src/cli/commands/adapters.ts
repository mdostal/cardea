// `cardea adapters list|show|check`: thin wrappers over the adapter operations (B2.18).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { adaptersCheckOperation, adaptersListOperation, adaptersShowOperation } from '../../operations/ops/adapters.js';

export function registerCommands(program: Command): void {
  const adapters = program.command('adapters').description('List, show and check the adapters of this version.');
  registerOperationCommand(adapters, adaptersListOperation, {
    name: 'list',
    options: [
      { flags: '--capability <id>', field: 'capability', description: 'only list adapters for this capability' },
    ],
  });
  registerOperationCommand(adapters, adaptersShowOperation, {
    name: 'show',
    arguments: [{ name: 'adapter', field: 'adapter', description: 'the adapter id, for example secrets.local' }],
  });
  registerOperationCommand(adapters, adaptersCheckOperation, {
    name: 'check',
    arguments: [
      { name: 'slug', field: 'slug', description: 'the receptionist to check' },
      { name: 'capability', field: 'capability', description: 'the capability, for example secrets' },
    ],
  });
}
