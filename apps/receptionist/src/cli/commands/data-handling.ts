// `cardea contacts forget`, `cardea memory export` and `cardea retention run`: thin wrappers over their
// operations.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  contactsForgetOperation,
  memoryExportOperation,
  retentionRunOperation,
} from '../../operations/ops/data-handling.js';

const SLUG = { name: 'slug', field: 'slug', description: 'the receptionist' };

const PERSON = [
  { flags: '--phone <number>', field: 'phone', description: 'the person, by phone number' },
  { flags: '--email <address>', field: 'email', description: 'the person, by the email address of their contact' },
  { flags: '--contact <id>', field: 'contact', description: 'the person, by the contact id a call shows' },
];

/** The command group an operation belongs to (`contacts.forget`: contacts), made once: other command modules add to it. */
function group(program: Command, operation: { name: string }, description: string): Command {
  const name = operation.name.split('.')[0] as string;
  return program.commands.find((command) => command.name() === name) ?? program.command(name).description(description);
}

export function registerCommands(program: Command): void {
  registerOperationCommand(
    group(program, contactsForgetOperation, 'The people a receptionist knows.'),
    contactsForgetOperation,
    {
      name: 'forget',
      arguments: [SLUG],
      options: PERSON,
    },
  );
  registerOperationCommand(
    group(program, memoryExportOperation, 'What a receptionist remembers.'),
    memoryExportOperation,
    {
      name: 'export',
      arguments: [SLUG],
      options: [
        { flags: '--to <file>', field: 'to', description: 'the new file to write, outside any git work tree' },
        ...PERSON,
      ],
    },
  );
  registerOperationCommand(
    group(program, retentionRunOperation, 'How long a receptionist keeps what it stores about callers.'),
    retentionRunOperation,
    {
      name: 'run',
      arguments: [SLUG],
      options: [{ flags: '--dry-run', field: 'dry_run', description: 'show what would be deleted; change nothing' }],
    },
  );
}
