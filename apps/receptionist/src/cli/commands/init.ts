// `cardea init`: a thin wrapper over the `init` operation; no logic here. The flags map to answers
// of the setup wizard; without --yes the terminal asks for the rest.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { tryAfterSetup } from '../../operations/interactive/try-it.js';
import { setupChromeOperation } from '../../operations/ops/doctor.js';
import { initOperation } from '../../operations/ops/init.js';
import { scenarioApplyOperation } from '../../operations/ops/scenario.js';
import { SETUP_OPTIONS } from '../../operations/ops/setup.js';
import { setupApplyOperation } from '../../operations/ops/setup-apply.js';

export function registerCommands(program: Command): void {
  registerOperationCommand(
    program.command('scenario').description('Install a scenario with terminal review.'),
    scenarioApplyOperation,
    {
      name: 'apply',
      options: [{ flags: '--file <file>', field: 'scenario', read: 'text', description: 'scenario YAML' }],
    },
  );
  const setup = registerOperationCommand(program, initOperation, {
    name: 'init',
    options: [
      { flags: '--receptionist <slug>', field: 'receptionist', description: 'the slug of the first receptionist' },
      ...SETUP_OPTIONS,
    ],
    // Once set up at the terminal, the wizard offers to try it (PANT-3007).
    after: tryAfterSetup,
  }).alias('setup');
  registerOperationCommand(setup, setupApplyOperation, {
    name: 'apply',
    arguments: [
      { name: 'answers.yaml', field: 'answers', description: 'setup YAML', read: 'yaml-input', maxBytes: 65536 },
    ],
  });
  registerOperationCommand(setup, setupChromeOperation, { name: 'chrome' });
}
