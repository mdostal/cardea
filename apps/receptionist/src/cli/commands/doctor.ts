// `cardea doctor`: a thin wrapper over the `doctor.run` operation, and with `--fix` over `doctor.fix`;
// it exits non-zero on any `fail`.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { doctorFixOperation, doctorRunOperation, setupChromeOperation } from '../../operations/ops/doctor.js';

export function registerCommands(program: Command): void {
  registerOperationCommand(
    program.command('setup').description('Install optional meeting software.'),
    setupChromeOperation,
    { name: 'chrome' },
  );
  registerOperationCommand(program, doctorRunOperation, {
    name: 'doctor',
    options: [{ flags: '--probe-model', field: 'probe_model', description: 'ask each local model for one token' }],
    instead: {
      flags: '--fix',
      description: 'repair what can be recomputed (public knowledge) instead of only checking',
      operation: doctorFixOperation,
    },
    exitCode: (output) => ((output as { level: string }[]).some((finding) => finding.level === 'fail') ? 1 : 0),
  });
}
