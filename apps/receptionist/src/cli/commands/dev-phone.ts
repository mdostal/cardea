// `cardea dev-phone --config <file> --public-url <https-url>` (s1-phone-twilio): the hidden
// development launcher that needs no instance home (a set-up receptionist is served by `cardea start`). Not an operation; it is
// listed in operations/exclusions.ts. No flag takes a secret.
import type { Command } from 'commander';
import { cliRuntimeOf } from '../../operations/commander.js';
import { runDevPhone } from '../../operations/interactive/dev-phone.js';
import { formatError } from '../output.js';

interface DevPhoneFlags {
  config?: string;
  publicUrl?: string;
}

export function registerCommands(program: Command): void {
  program
    .command('dev-phone', { hidden: true })
    .description('Development aid: answer real phone calls from a config file, with no instance home.')
    .option('--config <file>', 'the JSON screening config to use (see docs/phone.md)')
    .option('--public-url <https-url>', 'the https address the carrier reaches this machine at')
    .action(async (flags: DevPhoneFlags, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runDevPhone(
          { config: flags.config, publicUrl: flags.publicUrl },
          { env: runtime.env, write: (line) => runtime.stdout(`${line}\n`) },
        );
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
