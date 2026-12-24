// `cardea init`: a thin wrapper over the `init` operation; no logic here. The flags map to answers
// of the setup wizard; without --yes the terminal asks for the rest.
import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runSetupBrowser } from '../../operations/interactive/setup-browser.js';
import { tryAfterSetup } from '../../operations/interactive/try-it.js';
import { setupChromeOperation } from '../../operations/ops/doctor.js';
import { initOperation } from '../../operations/ops/init.js';
import { scenarioApplyOperation } from '../../operations/ops/scenario.js';
import { SETUP_OPTIONS } from '../../operations/ops/setup.js';
import { setupApplyOperation } from '../../operations/ops/setup-apply.js';
import { setupOverviewOperation, setupPrepareOperation } from '../../operations/ops/setup-guide.js';
import { formatError } from '../output.js';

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
  registerOperationCommand(setup, setupOverviewOperation, { name: 'overview' });
  registerOperationCommand(setup, setupPrepareOperation, { name: 'prepare' });
  // PANT-3320: the first setup in the browser. It owns the process and prints a pairing code, so it
  // wraps no operation and is listed in operations/exclusions.ts.
  setup
    .command('browser')
    .description(
      'Set up in the browser: prepare the instance home, start Cardea and print the setup wizard address with a one-time pairing code, at a terminal only.',
    )
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (flags: { home?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runSetupBrowser(flags, {
          env: runtime.env,
          isTerminal: runtime.isTerminal === true,
          services: runtime.services,
          ...(runtime.startService === undefined ? {} : { startService: runtime.startService }),
          write: runtime.stdout,
        });
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
