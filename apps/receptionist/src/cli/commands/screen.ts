// `cardea screen …`: a thin wrapper over the call screen's read (s24-screen-shell); no logic here.

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { screenPointHideOperation, screenPointPinOperation, screenShowOperation } from '../../operations/ops/screen.js';

export function registerCommands(program: Command): void {
  const screen = program.command('screen').description("What the operator's call screen shows for a meeting.");
  registerOperationCommand(screen, screenShowOperation, {
    name: 'show',
    arguments: [
      { name: 'slug', field: 'slug', description: 'the receptionist' },
      { name: 'id', field: 'id', description: 'the meeting id, from cardea meetings list' },
    ],
  });
  const point = screen.command('point').description("One of Cardea's quick points on the call screen.");
  for (const [name, operation, undo] of [
    ['hide', screenPointHideOperation, 'show it again'],
    ['pin', screenPointPinOperation, 'unpin it'],
  ] as const) {
    registerOperationCommand(point, operation, {
      name,
      arguments: [
        { name: 'slug', field: 'slug', description: 'the receptionist' },
        { name: 'id', field: 'id', description: 'the meeting id, from cardea meetings list' },
        { name: 'point', field: 'point', description: 'the point id, from cardea screen show' },
      ],
      options: [{ flags: '--undo', field: 'undo', description: undo }],
    });
  }
}
