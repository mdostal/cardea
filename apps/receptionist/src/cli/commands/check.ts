// Live checks (PANT-3224). `cardea check live meeting <slug>` books a real Google Meet meeting and is
// terminal only; its logic lives in operations/interactive/live-meeting.ts.
import type { Command } from 'commander';
import { cliRuntimeOf } from '../../operations/commander.js';
import { runLiveMeetingCheck } from '../../operations/interactive/live-meeting.js';
import { formatError } from '../output.js';

export function registerCommands(program: Command): void {
  const check = program.command('check').description('Run live checks against real services.');
  const live = check.command('live').description('Checks that use real accounts and cost real minutes.');

  live
    .command('meeting')
    .description(
      'Book a real 15-minute Google Meet meeting, let the receptionist join it, ask three recorded questions and record the result.',
    )
    .argument('<slug>', 'the receptionist')
    .requiredOption('--attendee <email>', "the invited account: the receptionist's own, so nobody outside is invited")
    .requiredOption('--tester-profile <dir>', 'a scope directory whose chrome profile is signed in as the tester')
    .option('--no-record', 'print the result without writing it to docs/live-checks.yaml')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async function (this: Command, slug: string) {
      const runtime = cliRuntimeOf(this);
      const opts = this.opts<{ home?: string; attendee: string; testerProfile: string; record: boolean }>();
      try {
        const code = await runLiveMeetingCheck(slug, opts, {
          env: runtime.env,
          interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
        });
        if (code !== 0) runtime.setExitCode(code);
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
