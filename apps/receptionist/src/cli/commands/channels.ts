// `cardea channels list|connect|audience|disconnect`: thin wrappers over the channels operations
// (channels plan 4.9); no logic here. `connect` asks for the channel's secrets at the terminal.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  channelsAudienceOperation,
  channelsConnectOperation,
  channelsDisconnectOperation,
  channelsListOperation,
} from '../../operations/ops/channels.js';

export function registerCommands(program: Command): void {
  const channels = program
    .command('channels')
    .description('List, connect and disconnect the text channels of a receptionist.');
  const slug = { name: 'slug', field: 'slug', description: 'the receptionist' };
  const adapter = {
    name: 'adapter',
    field: 'adapter',
    description: 'the text channel adapter id, for example channel.example',
  };
  const account = {
    flags: '--account <label>',
    field: 'account',
    description:
      'another account of the same adapter, for example work (a second Gmail inbox); leave out for the first',
  };
  registerOperationCommand(channels, channelsListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(channels, channelsConnectOperation, {
    name: 'connect',
    arguments: [slug, adapter],
    options: [
      account,
      {
        flags: '--settings <file>',
        field: 'settings',
        description: "a JSON file with the channel's settings (never its secrets; those are asked for here)",
        read: 'json-file',
      },
    ],
  });
  registerOperationCommand(channels, channelsAudienceOperation, {
    name: 'audience',
    arguments: [slug, adapter, { name: 'audience', field: 'audience', description: 'operator_only or guests' }],
    options: [account],
  });
  registerOperationCommand(channels, channelsDisconnectOperation, {
    name: 'disconnect',
    arguments: [slug, adapter],
    options: [account],
  });
}
