// `cardea receptionist add`, `list` and `rename`: thin wrappers over their operations; no
// logic here. The flags of `add` map to answers of the setup wizard; without --yes the terminal asks
// for the rest.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { tryAfterSetup } from '../../operations/interactive/try-it.js';
import { receptionistAnswersForOperation } from '../../operations/ops/answers-for.js';
import {
  receptionistBackupOperation,
  receptionistRemoveOperation,
  receptionistRestoreOperation,
} from '../../operations/ops/lifecycle.js';
import {
  receptionistAddOperation,
  receptionistListOperation,
  receptionistRenameOperation,
} from '../../operations/ops/receptionist.js';
import { SETUP_OPTIONS } from '../../operations/ops/setup.js';
import { formatOutput } from '../output.js';

export function registerCommands(program: Command): void {
  const receptionist = program
    .command('receptionist')
    .description('Add, list, rename, back up, restore and remove the receptionists of the instance.');
  registerOperationCommand(receptionist, receptionistAddOperation, {
    name: 'add',
    // Optional (PANT-2741): left out, the wizard suggests it from the name callers hear.
    arguments: [
      {
        name: 'slug',
        field: 'slug',
        optional: true,
        description: 'the short name (slug) of the new receptionist; left out, the wizard suggests one from its name',
      },
    ],
    options: SETUP_OPTIONS,
    // Once set up at the terminal, the wizard offers to try it (PANT-3007).
    after: tryAfterSetup,
  });
  registerOperationCommand(receptionist, receptionistListOperation, {
    name: 'list',
    // One short line each; job, side, assistant and lines (PANT-3747) are for pages and agents, with --json.
    print: (output) => {
      const { receptionists } = output as { receptionists: Record<string, unknown>[] };
      const rows = receptionists.map(({ slug, brand, name, named, state }) => ({ slug, brand, name, named, state }));
      return formatOutput({ receptionists: rows }, { json: false });
    },
  });
  registerOperationCommand(receptionist, receptionistRenameOperation, {
    name: 'rename',
    arguments: [
      { name: 'slug', field: 'slug', description: 'the slug of the receptionist to rename' },
      {
        name: 'name',
        field: 'name',
        optional: true,
        description: 'the name you see for it; callers never hear it. Left out, it goes back to the usual name',
      },
    ],
  });
  registerOperationCommand(receptionist, receptionistAnswersForOperation, {
    name: 'answers-for',
    arguments: [
      { name: 'slug', field: 'slug', description: 'the slug of the receptionist' },
      { name: 'name', field: 'name', optional: true, description: 'the company, or with --personal your own name' },
    ],
    options: [
      { flags: '--personal', field: 'personal', description: 'it answers for a person, not a company' },
      {
        flags: '--together',
        field: 'together',
        description: 'change every receptionist that answers for the same one',
      },
    ],
  });
  registerOperationCommand(receptionist, receptionistBackupOperation, {
    name: 'backup',
    arguments: [{ name: 'slug', field: 'slug', description: 'the slug of the receptionist to back up' }],
    options: [{ flags: '--to <dir>', field: 'to', description: 'directory to write the backup into' }],
  });
  registerOperationCommand(receptionist, receptionistRestoreOperation, {
    name: 'restore',
    options: [
      { flags: '--from <dir>', field: 'from', description: 'backup directory to restore from' },
      { flags: '--as <slug>', field: 'as', description: 'slug for the restored receptionist' },
    ],
  });
  registerOperationCommand(receptionist, receptionistRemoveOperation, {
    name: 'remove',
    arguments: [{ name: 'slug', field: 'slug', description: 'the slug of the receptionist to remove' }],
    options: [
      { flags: '--backup-to <dir>', field: 'backupTo', description: 'back up the receptionist first into <dir>' },
      { flags: '--now', field: 'now', description: 'end live sessions immediately instead of waiting to drain' },
      {
        flags: '--drain-seconds <n>',
        field: 'drainSeconds',
        description: 'how long calls in progress may go on before they are ended (default 60)',
      },
      {
        flags: '--purge-secrets',
        field: 'purgeSecrets',
        description: 'remove unshared secrets belonging only to this receptionist',
      },
    ],
  });
}
