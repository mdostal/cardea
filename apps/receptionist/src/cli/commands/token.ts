// `cardea token show` and `cardea token rotate` (f3-token-cmds). `rotate` is a thin wrapper over the
// `token.rotate` operation; `show` prints the token, so it wraps no operation and is listed in
// operations/exclusions.ts. No flag takes the token: `--header-file` names where to write it.
import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runTokenShow } from '../../operations/interactive/token-show.js';
import { ROTATE_SENTENCE, tokenRotateOperation } from '../../operations/ops/token.js';
import { formatError } from '../output.js';

export function registerCommands(program: Command): void {
  const token = program.command('token').description('Show or rotate the operator token.');
  token
    .command('show')
    .description('Print a token at a terminal after a typed confirmation, or write it as a curl header file.')
    .option('--scope <scope>', 'which token to show: operator, read, or mcp (default: operator)')
    .option(
      '--header-file <path>',
      'write "Authorization: Bearer <token>" to this new file (mode 0600) for curl -H @<path>',
    )
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (flags: { headerFile?: string; home?: string; scope?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runTokenShow(flags, {
          env: runtime.env,
          isTerminal: runtime.isTerminal === true,
          ask: runtime.ask,
          write: runtime.stdout,
        });
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
  registerOperationCommand(token, tokenRotateOperation, {
    name: 'rotate',
    options: [
      { flags: '--scope <scope>', field: 'scope', description: 'which token to rotate: operator, read, or mcp' },
      { flags: '--confirm <sentence>', field: 'confirm', description: `the sentence "${ROTATE_SENTENCE}"` },
    ],
    ask: {
      field: 'confirm',
      question: `Type "${ROTATE_SENTENCE}" to rotate the operator token: `,
      missing: `Confirm with --confirm "${ROTATE_SENTENCE}", or run this at a terminal to type it.`,
    },
  });
}
