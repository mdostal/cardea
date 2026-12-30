// `cardea outgoing ...`: messages whose end nobody knows (s46-gate, D27).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { outgoingListOperation, outgoingSettleOperation } from '../../operations/ops/outgoing.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const outgoing = program.command('outgoing').description('Messages that may or may not have gone out.');
  registerOperationCommand(outgoing, outgoingListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(outgoing, outgoingSettleOperation, {
    name: 'settle',
    arguments: [slug, { name: 'id', field: 'id', description: 'the message, from cardea outgoing list' }],
    options: [{ flags: '--left <yes|no>', field: 'left', description: 'yes: it went out; no: it did not' }],
  });
}
