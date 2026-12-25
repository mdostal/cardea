// `cardea screen …`: a thin wrapper over the call screen's read (s24-screen-shell); no logic here.

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { screenShowOperation } from '../../operations/ops/screen.js';

export function registerCommands(program: Command): void {
  const screen = program.command('screen').description("What the operator's call screen shows for a meeting.");
  registerOperationCommand(screen, screenShowOperation, {
    name: 'show',
    arguments: [
      { name: 'slug', field: 'slug', description: 'the receptionist' },
      { name: 'id', field: 'id', description: 'the meeting id, from cardea meetings list' },
    ],
  });
}
