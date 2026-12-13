// `cardea doctor`: a thin wrapper over the `doctor.run` operation; it exits non-zero on any `fail`.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { doctorRunOperation } from '../../operations/ops/doctor.js';

export function registerCommands(program: Command): void {
  registerOperationCommand(program, doctorRunOperation, {
    name: 'doctor',
    exitCode: (output) => ((output as { level: string }[]).some((finding) => finding.level === 'fail') ? 1 : 0),
  });
}
