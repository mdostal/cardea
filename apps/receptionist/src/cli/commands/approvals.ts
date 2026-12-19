// The approval commands (F6b, D41). `cardea approvals list` wraps `approvals.list`; `cardea approve <id>`
// and `cardea refuse <id>` are terminal only, and its logic lives in operations/interactive/approvals.ts (B2.18).
import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runApprove, runRefuse } from '../../operations/interactive/approvals.js';
import { approvalsListOperation } from '../../operations/ops/approvals.js';
import { formatError, formatOutput } from '../output.js';

export function registerCommands(program: Command): void {
  const approvalsCmd = program.command('approvals').description('Inspect pending approvals awaiting human review.');

  registerOperationCommand(approvalsCmd, approvalsListOperation, { name: 'list' });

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

  program
    .command('refuse')
    .description('Refuse a pending change at an interactive terminal; nothing it asked for happens.')
    .argument('<id>', 'the pending approval id')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .option('--json', 'print the result as JSON')
    .action(async function (this: Command, id: string) {
      const runtime = cliRuntimeOf(this);
      const opts = this.opts<{ home?: string; json?: boolean }>();
      try {
        const result = await runRefuse(id, opts, runtime);
        runtime.stdout(formatOutput(result, { json: opts.json === true }));
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
