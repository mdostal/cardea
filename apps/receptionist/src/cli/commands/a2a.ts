// `cardea a2a peers add|rotate|remove|list|token` (c4-a2a-exposure, channels plan 4.6): thin wrappers
// over the `a2a.peers` operations. `token` prints a token once, so it wraps no operation and is listed
// in operations/exclusions.ts.
import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runA2aToken } from '../../operations/interactive/a2a-token.js';
import {
  a2aPeersAddOperation,
  a2aPeersListOperation,
  a2aPeersRemoveOperation,
  a2aPeersRotateOperation,
} from '../../operations/ops/a2a.js';
import { formatError } from '../output.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const peer = { name: 'peer', field: 'peer', description: 'the peer id that list shows' } as const;

export function registerCommands(program: Command): void {
  const a2a = program.command('a2a').description('Let other AI agents talk to a receptionist over the A2A protocol.');
  const peers = a2a.command('peers').description('The agents that may, and their tokens.');
  registerOperationCommand(peers, a2aPeersListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(peers, a2aPeersAddOperation, {
    name: 'add',
    arguments: [slug, { name: 'label', field: 'label', description: 'whose agent it is, for your own list' }],
  });
  peers
    .command('token')
    .description('Make the token of a peer that has none and print it once, at a terminal only.')
    .argument('<slug>', slug.description)
    .argument('<peer>', peer.description)
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (name: string, id: string, flags: { home?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runA2aToken(
          { ...flags, slug: name, peer: id },
          {
            env: runtime.env,
            isTerminal: runtime.isTerminal === true,
            services: runtime.services,
            write: runtime.stdout,
          },
        );
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
  registerOperationCommand(peers, a2aPeersRotateOperation, { name: 'rotate', arguments: [slug, peer] });
  registerOperationCommand(peers, a2aPeersRemoveOperation, { name: 'remove', arguments: [slug, peer] });
}
