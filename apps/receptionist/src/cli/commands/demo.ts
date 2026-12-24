// `cardea demo` (PANT-3399): the browser demo for people who have not set Cardea up. It owns the
// process like `start`, so it wraps no operation and is listed in operations/exclusions.ts.
import type { Command } from 'commander';
import { cliRuntimeOf } from '../../operations/commander.js';
import { runDemo } from '../../operations/interactive/demo.js';
import { formatError } from '../output.js';

export function registerCommands(program: Command): void {
  program
    .command('demo')
    .description(
      'Try Cardea in the browser before setting it up: the real screens with example data and scripted replies, no key needed.',
    )
    .option('--port <port>', 'the port on 127.0.0.1 (default: any free port)')
    .action(async (flags: { port?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runDemo(flags, { write: runtime.stdout });
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
