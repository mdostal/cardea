// `cardea screen …`: thin wrappers over the call screen's read (s24-screen-shell) and the operator's own notes
// (s24-own-notes), the points (s24-points) and asking Cardea (s24-ask-cardea); no logic here.

import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  screenAskOperation,
  screenNoteAddOperation,
  screenNoteDeleteOperation,
  screenNoteEditOperation,
  screenNotePinOperation,
  screenPointHideOperation,
  screenPointPinOperation,
  screenShowOperation,
} from '../../operations/ops/screen.js';

export function registerCommands(program: Command): void {
  const screen = program.command('screen').description("What the operator's call screen shows for a meeting.");
  const slug = { name: 'slug', field: 'slug', description: 'the receptionist' };
  const id = { name: 'id', field: 'id', description: 'the meeting id, from cardea meetings list' };
  const note = { name: 'note', field: 'note', description: 'the note id, from cardea screen show' };
  registerOperationCommand(screen, screenShowOperation, { name: 'show', arguments: [slug, id] });
  registerOperationCommand(screen, screenAskOperation, {
    name: 'ask',
    arguments: [slug, id, { name: 'question', field: 'question', description: 'your question about the call' }],
    options: [{ flags: '--no-wait', field: 'wait', description: 'return at once; the answer follows on the stream' }],
  });
  const notes = screen.command('note').description('Your own notes on a meeting, marked as yours on its screen.');
  registerOperationCommand(notes, screenNoteAddOperation, {
    name: 'add',
    arguments: [slug, id, { name: 'text', field: 'text', description: 'the note' }],
  });
  registerOperationCommand(notes, screenNoteEditOperation, {
    name: 'edit',
    arguments: [slug, id, note, { name: 'text', field: 'text', description: 'the new text' }],
  });
  registerOperationCommand(notes, screenNotePinOperation, {
    name: 'pin',
    arguments: [slug, id, note],
    options: [
      {
        flags: '--pinned <true|false>',
        field: 'pinned',
        description: 'false unpins the note (default true)',
        parse: (value) => value !== 'false',
      },
    ],
  });
  registerOperationCommand(notes, screenNoteDeleteOperation, { name: 'delete', arguments: [slug, id, note] });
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
