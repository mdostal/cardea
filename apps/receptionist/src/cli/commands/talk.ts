// `cardea talk <slug>` (s1-console-channel): a text conversation with a receptionist in the terminal.
// An interactive session, not an operation; it is listed in operations/exclusions.ts. No flag takes a
// secret: a typed session reads its model from the environment (see README, "cardea talk").
import type { Command } from 'commander';
import { cliRuntimeOf } from '../../operations/commander.js';
import { formatError } from '../output.js';

interface TalkFlags {
  caller?: string;
  script?: string;
  config?: string;
}

export function registerCommands(program: Command): void {
  program
    .command('talk')
    .description('Talk to a receptionist in the terminal, as a caller would; Ctrl-D or Ctrl-C hangs up.')
    .argument('[slug]', 'the receptionist to talk to')
    .option('--caller <label>', 'who you are playing; memory follows this label (default: console)')
    .option('--script <file>', 'replay a *.convo.yaml conversation fixture instead of typing')
    .option('--config <file>', 'the JSON screening config to use (see docs/screening.md)')
    .action(async (slug: string | undefined, flags: TalkFlags, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        const { runTalk } = await import('../../operations/interactive/talk.js');
        // The session prints its transcript, then the one-line outcome and a taken message's fields.
        await runTalk(
          { slug, caller: flags.caller, script: flags.script, config: flags.config },
          { env: runtime.env, write: (line) => runtime.stdout(`${line}\n`) },
        );
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
