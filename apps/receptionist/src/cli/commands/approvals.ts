// Terminal-only approval commands (F6b, D41): `cardea approvals list` and `cardea approve <id>`.
// Thin wrapper: all logic lives in operations/interactive/approvals.ts (B2.18).
import type { Command } from 'commander';
import { cliRuntimeOf } from '../../operations/commander.js';
import { runApprovalsList, runApprove } from '../../operations/interactive/approvals.js';
import { formatError, formatOutput } from '../output.js';

export function registerCommands(program: Command): void {
  const approvalsCmd = program.command('approvals').description('Inspect pending approvals awaiting human review.');

  approvalsCmd
    .command('list')
    .description('List pending approvals with their full described change, expiry and requesting surface.')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .option('--json', 'print the result as JSON')
    .action(async function (this: Command) {
      const runtime = cliRuntimeOf(this);
      const opts = this.opts<{ home?: string; json?: boolean }>();
      try {
        const result = await runApprovalsList(opts, runtime);
        runtime.stdout(formatOutput(result, { json: opts.json === true }));
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });

  program
    .command('approve')
    .description('Approve and apply a pending safety-critical change at an interactive terminal.')
    .argument('<id>', 'the pending approval id')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .option('--json', 'print the result as JSON')
    .action(async function (this: Command, id: string) {
      const runtime = cliRuntimeOf(this);
      const opts = this.opts<{ home?: string; json?: boolean }>();
      try {
        const result = await runApprove(id, opts, runtime);
        runtime.stdout(formatOutput(result, { json: opts.json === true }));
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
