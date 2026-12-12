// Builds the `cardea` program: `version`, which wraps no operation, and every command module in
// cli/commands/. cli/main.ts runs it on the process; tests build it with their own runtime.
import { Command } from 'commander';
import { version } from '../core/version.js';
import { bindCliRuntime, type CliRuntime } from '../operations/commander.js';
import { registerCommands as registerAdapters } from './commands/adapters.js';
import { registerCommands as registerInit } from './commands/init.js';
import { registerCommands as registerReceptionist } from './commands/receptionist.js';
import { registerCommands as registerStart } from './commands/start.js';
import { registerCommands as registerStatus } from './commands/status.js';

export function createProgram(runtime: CliRuntime): Command {
  const program = new Command('cardea').description('Cardea, the AI receptionist.');
  bindCliRuntime(program, runtime);

  program
    .command('version')
    .description('Print the Cardea version.')
    .action(() => {
      runtime.stdout(`${version}\n`);
    });

  registerInit(program);
  registerReceptionist(program);
  registerAdapters(program);
  registerStart(program);
  registerStatus(program);
  return program;
}
