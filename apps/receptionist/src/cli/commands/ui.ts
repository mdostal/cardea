// `cardea ui pair` and `cardea ui sessions list|revoke` (ui-auth-session). `sessions` are thin
// wrappers over the `ui.sessions.*` operations; `pair` prints a one-time code, so it wraps no
// operation and is listed in operations/exclusions.ts.
import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runUiPair } from '../../operations/interactive/ui-pair.js';
import {
  uiPushKeyOperation,
  uiPushSubscribeOperation,
  uiPushUnsubscribeOperation,
  uiSessionsListOperation,
  uiSessionsRevokeOperation,
} from '../../operations/ops/ui.js';
import { formatError } from '../output.js';

const collect = (value: string, previous: string[] = []) => [...previous, value];

export function registerCommands(program: Command): void {
  const ui = program
    .command('ui')
    .description('Sign a browser in to the operator UI, list and revoke browser sessions.');
  ui.command('pair')
    .description('Print the operator UI address and a one-time pairing code, at a terminal only.')
    .option('--receptionist <slug>', 'a receptionist the browser may see; repeat for more (default: all)', collect)
    .option(
      '--approve-joiner-sign-in <slug>',
      'Approve one hidden Google sign-in for this receptionist instead of pairing a device.',
    )
    .option(
      '--whole-install',
      'also allow install-wide views (the desk backlog and its daily report); not with --receptionist',
    )
    .option('--name <label>', 'a label for the device, shown in `ui sessions list`')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(
      async (
        flags: { receptionist?: string[]; wholeInstall?: boolean; name?: string; home?: string },
        self: Command,
      ) => {
        const runtime = cliRuntimeOf(self);
        try {
          await runUiPair(flags, {
            env: runtime.env,
            isTerminal: runtime.isTerminal === true,
            services: runtime.services,
            write: runtime.stdout,
          });
        } catch (error) {
          runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
          runtime.setExitCode(1);
        }
      },
    );
  const sessions = ui.command('sessions').description('List or revoke browser sessions.');
  registerOperationCommand(sessions, uiSessionsListOperation, { name: 'list' });
  registerOperationCommand(sessions, uiSessionsRevokeOperation, {
    name: 'revoke',
    arguments: [{ name: 'id', field: 'id', description: 'the session id, from `cardea ui sessions list`' }],
  });
  const push = ui
    .command('push')
    .description("Web push to browser sessions: the install's key, subscribe, unsubscribe.");
  registerOperationCommand(push, uiPushKeyOperation, { name: 'key' });
  registerOperationCommand(push, uiPushSubscribeOperation, {
    name: 'subscribe',
    options: [
      { flags: '--session <id>', field: 'session', description: 'the browser session, from `cardea ui sessions list`' },
      {
        flags: '--endpoint <url>',
        field: 'endpoint',
        description: "the push service address from the browser's subscription",
      },
      {
        flags: '--keys-file <path>',
        field: 'keys',
        read: 'json-file',
        description: 'a JSON file holding the subscription keys {"p256dh": ..., "auth": ...}',
      },
    ],
  });
  registerOperationCommand(push, uiPushUnsubscribeOperation, {
    name: 'unsubscribe',
    options: [
      { flags: '--session <id>', field: 'session', description: 'the browser session, from `cardea ui sessions list`' },
    ],
  });
}
