// `cardea intake …`: thin wrappers over the setup-interview operations (S16-09, S16-10). An interview is started
// with `cardea talk <slug> --intake <name>` or `cardea meetings join <slug> --intake <name>`; `review` shows its
// cards and `apply` creates them after one confirmation.
import type { Command } from 'commander';
import { registerOperationCommand, textFile } from '../../operations/commander.js';
import {
  intakeApplyOperation,
  intakeDraftOperation,
  intakeListOperation,
  intakeNoteOperation,
  intakeRemoveOperation,
  intakeReviewOperation,
  intakeShowOperation,
  intakeWaysOperation,
} from '../../operations/ops/intake.js';
import { intakeRehearseOperation, intakeTestCallsOperation } from '../../operations/ops/intake-test-calls.js';
import { OperationError } from '../../operations/registry.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist that held the interview' } as const;
const name = { name: 'name', field: 'name', description: 'the interview name, from cardea intake list' } as const;

/** `--edits <file>`: a JSON list of card edits, or an object holding one under `edits`. */
function editsFile(path: string): unknown {
  const { text } = textFile('--edits', path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OperationError(`--edits: ${path} is not JSON`);
  }
  return Array.isArray(parsed) ? parsed : (parsed as { edits?: unknown } | null)?.edits;
}
const edits = {
  flags: '--edits <file>',
  field: 'edits',
  description: 'a JSON file of card edits, such as [{"id":"r1","booking":"off"}]',
  parse: editsFile,
} as const;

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
  registerOperationCommand(intake, intakeReviewOperation, {
    name: 'review',
    arguments: [slug, name],
    options: [edits],
  });
  registerOperationCommand(intake, intakeApplyOperation, { name: 'apply', arguments: [slug, name], options: [edits] });
  registerOperationCommand(intake, intakeNoteOperation, {
    name: 'note',
    arguments: [
      slug,
      name,
      {
        name: 'item',
        field: 'item',
        description: 'the note to type over, as intake show names it, such as company_name',
      },
      { name: 'value', field: 'value', description: 'the new words' },
    ],
    options: [{ flags: '--about <id>', field: 'about', description: 'the receptionist it is about, such as r1' }],
  });
  registerOperationCommand(intake, intakeRemoveOperation, { name: 'remove', arguments: [slug, name] });
  registerOperationCommand(intake, intakeWaysOperation, { name: 'ways', arguments: [slug] });
  const made = { name: 'slug', field: 'slug', description: 'a receptionist the interview made' } as const;
  registerOperationCommand(intake, intakeRehearseOperation, { name: 'rehearse', arguments: [made] });
  registerOperationCommand(intake, intakeTestCallsOperation, {
    name: 'test-calls',
    arguments: [{ ...made, description: 'show only this receptionist', optional: true }],
  });
}
