// `cardea wizard next` and `cardea wizard stack`: thin wrappers over wizard.next, the plan the browser
// wizard reads (ui-wizard-settings), and wizard.stack, the recommended stack (D75).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { wizardNextOperation, wizardStackOperation } from '../../operations/ops/wizard.js';

export function registerCommands(program: Command): void {
  const wizard = program.command('wizard').description('Read the setup wizard plan.');
  registerOperationCommand(wizard, wizardNextOperation, {
    name: 'next',
    options: [
      {
        flags: '--answers <file>',
        field: 'answers',
        description: 'a JSON file of the answers so far; protected values are never in it',
        read: 'json-file',
      },
      { flags: '--slug <slug>', field: 'slug', description: 'the receptionist being reconfigured' },
      { flags: '--capability <id>', field: 'capability', description: 'reconfigure only this capability' },
      { flags: '--preset <type>', field: 'preset', description: 'the receptionist type' },
    ],
  });
  registerOperationCommand(wizard, wizardStackOperation, {
    name: 'stack',
    options: [{ flags: '--slug <slug>', field: 'slug', description: 'show what this receptionist uses now' }],
  });
}
