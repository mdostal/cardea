// `cardea init`: a thin wrapper over the `init` operation; no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { initOperation } from '../../operations/ops/init.js';

export function registerCommands(program: Command): void {
  registerOperationCommand(program, initOperation, {
    name: 'init',
    options: [
      { flags: '--receptionist <slug>', field: 'receptionist', description: 'the slug of the first receptionist' },
      { flags: '--brand <name>', field: 'brand', description: 'the name callers hear' },
      { flags: '--blurb <text>', field: 'blurb', description: 'one line on what the receptionist is for' },
    ],
  });
}
