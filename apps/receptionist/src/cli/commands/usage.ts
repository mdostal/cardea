// `cardea usage …`: a thin wrapper over the usage operation (PANT-2889). Facts only, no prices (D8).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { usageListOperation } from '../../operations/ops/usage.js';

export function registerCommands(program: Command): void {
  const usage = program
    .command('usage')
    .description("Read the usage facts of a receptionist's finished calls and meetings; no prices.");
  registerOperationCommand(usage, usageListOperation, {
    name: 'list',
    arguments: [{ name: 'slug', field: 'slug', description: 'the receptionist' }],
    options: [
      { flags: '--limit <n>', field: 'limit', description: 'at most this many calls (1-500, default 50)' },
      { flags: '--ended-after <time>', field: 'ended_after', description: 'only calls that ended after this ISO time' },
      { flags: '--cursor <cursor>', field: 'cursor', description: 'the next cursor a previous page printed' },
    ],
  });
}
