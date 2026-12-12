// `cardea start`: runs the service. It wraps no operation because it owns the process
// (operations/exclusions.ts); the service itself is started by the runtime, never here.
import type { Command } from 'commander';
import { registerProcessCommand } from '../../operations/commander.js';
import { formatStarted } from '../output.js';

export function registerCommands(program: Command): void {
  registerProcessCommand(
    program,
    {
      name: 'start',
      description:
        'Start the service on an initialised home: the operator listener on CARDEA_HOST:CARDEA_PORT (default 127.0.0.1:8752).',
    },
    async ({ runtime, home }) => {
      if (runtime.startService === undefined) throw new Error('This program cannot start the service.');
      runtime.stdout(formatStarted(await runtime.startService(home)));
    },
  );
}
