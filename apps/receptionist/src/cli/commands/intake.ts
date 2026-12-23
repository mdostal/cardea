// `cardea intake …`: thin wrappers over the setup-interview operations (S16-09). An interview is started
// with `cardea talk <slug> --intake <name>` or `cardea meetings join <slug> --intake <name>`.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  intakeDraftOperation,
  intakeListOperation,
  intakeRemoveOperation,
  intakeShowOperation,
  intakeWaysOperation,
} from '../../operations/ops/intake.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist that held the interview' } as const;
const name = { name: 'name', field: 'name', description: 'the interview name, from cardea intake list' } as const;

export function registerCommands(program: Command): void {
  const intake = program
    .command('intake')
    .description('Read the drafts of setup interviews; start one with cardea talk <slug> --intake <name>.');
  registerOperationCommand(intake, intakeListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(intake, intakeShowOperation, { name: 'show', arguments: [slug, name] });
  registerOperationCommand(intake, intakeDraftOperation, {
    name: 'draft',
    arguments: [
      slug,
      name,
      { name: 'receptionist', field: 'receptionist', description: 'its id from cardea intake show, such as r1' },
    ],
    options: [{ flags: '--to <file>', field: 'to', description: 'write the draft to this new file' }],
  });
  registerOperationCommand(intake, intakeRemoveOperation, { name: 'remove', arguments: [slug, name] });
  registerOperationCommand(intake, intakeWaysOperation, { name: 'ways', arguments: [slug] });
}
