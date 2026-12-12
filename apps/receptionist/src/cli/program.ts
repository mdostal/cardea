// Builds the `cardea` program: the two commands that wrap no operation and every command module in
// cli/commands/. cli/main.ts runs it on the process; tests build it with their own runtime.
import { Command } from 'commander';
import { startOperatorService } from '../core/main.js';
import { version } from '../core/version.js';
import { bindCliRuntime, type CliRuntime } from '../operations/commander.js';
import { registerCommands as registerAdapters } from './commands/adapters.js';
import { registerCommands as registerCalls } from './commands/calls.js';
import { registerCommands as registerInit } from './commands/init.js';
import { registerCommands as registerMessages } from './commands/messages.js';
import { registerCommands as registerReceptionist } from './commands/receptionist.js';
import { registerCommands as registerSettings } from './commands/settings.js';
import { registerCommands as registerTalk } from './commands/talk.js';

export function createProgram(runtime: CliRuntime): Command {
  const program = new Command('cardea').description('Cardea, the AI receptionist.');
  bindCliRuntime(program, runtime);

  program
    .command('version')
    .description('Print the Cardea version.')
    .action(() => {
      runtime.stdout(`${version}\n`);
    });

  program
    .command('start')
    .description('Start the operator service (GET /health on CARDEA_HOST:CARDEA_PORT, default 127.0.0.1:8752).')
    .action(async () => {
      const server = await startOperatorService();
      const stop = () => {
        void server.close().then(() => process.exit(0));
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });

  registerInit(program);
  registerReceptionist(program);
  registerAdapters(program);
  registerSettings(program);
  registerMessages(program);
  registerCalls(program);
  registerTalk(program);
  return program;
}
