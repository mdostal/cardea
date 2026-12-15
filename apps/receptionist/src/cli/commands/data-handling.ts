// `cardea contacts forget`, `cardea memory …` and `cardea retention run`: thin wrappers over their operations.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  contactsForgetOperation,
  memoryExportOperation,
  retentionRunOperation,
} from '../../operations/ops/data-handling.js';
import {
  memoryAccountImportOperation,
  memoryAccountSetOperation,
  memoryAccountShowOperation,
} from '../../operations/ops/memory-account.js';
import { memoryCardsBuildOperation } from '../../operations/ops/memory-cards.js';
import { memoryMoveOperation } from '../../operations/ops/memory-move.js';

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
  const memory = group(program, memoryExportOperation, 'What a receptionist remembers.');
  registerOperationCommand(memory, memoryExportOperation, {
    name: 'export',
    arguments: [SLUG],
    options: [
      { flags: '--to <file>', field: 'to', description: 'the new file to write, outside any git work tree' },
      ...PERSON,
    ],
  });
  const account = memory.command('account').description('Per-caller account records for an internal call centre.');
  registerOperationCommand(account, memoryAccountSetOperation, {
    name: 'set',
    arguments: [
      SLUG,
      { name: 'key', field: 'key', description: 'the account key' },
      { name: 'value', field: 'value', description: 'the account value' },
    ],
    options: [{ flags: '--phone <number>', field: 'phone', description: 'the caller phone number' }],
  });
  registerOperationCommand(account, memoryAccountShowOperation, {
    name: 'show',
    arguments: [SLUG],
    options: [
      { flags: '--phone <number>', field: 'phone', description: 'the caller phone number' },
      { flags: '--fields <names>', field: 'keys', description: 'comma-separated account keys to read' },
    ],
  });
  registerOperationCommand(account, memoryAccountImportOperation, {
    name: 'import',
    arguments: [
      SLUG,
      {
        name: 'file',
        field: 'file',
        description: 'a CSV file with columns phone, key, value (at most 10 MB, 20,000 rows)',
        read: 'text-file',
        maxBytes: 10 * 1024 * 1024,
      },
    ],
    options: [{ flags: '--dry-run', field: 'dry_run', description: 'show what would be written; write nothing' }],
  });
  const cards = memory.command('cards').description('The short card a receptionist keeps about each caller.');
  registerOperationCommand(cards, memoryCardsBuildOperation, {
    name: 'build',
    arguments: [SLUG],
    options: [{ flags: '--dry-run', field: 'dry_run', description: 'show how many model calls it takes; make none' }],
  });
  registerOperationCommand(memory, memoryMoveOperation, {
    name: 'move',
    arguments: [SLUG],
    options: [
      { flags: '--to <adapter>', field: 'to', description: 'target memory adapter (for example memory.mnemosyne)' },
    ],
  });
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
