// `cardea stop`: on Windows, asks the service running on a home to close as it does on SIGTERM elsewhere, and waits
// until it has (PANT-3724). It wraps no operation (operations/exclusions.ts). On Linux and macOS it refuses and says
// how the service stops there, so it never reports a stop it did not make.
import type { Command } from 'commander';
import { requestStop } from '../../home/stop-request.js';
import { registerProcessCommand } from '../../operations/commander.js';

export function registerCommands(program: Command): void {
  registerProcessCommand(
    program,
    {
      name: 'stop',
      description:
        'On Windows: stop the service running on this home, closing its calls and the programs it started. Elsewhere it says how the service stops.',
    },
    async ({ runtime, home }) => {
      runtime.stdout(await requestStop(home, { platform: runtime.platform ?? process.platform }));
    },
  );
}
