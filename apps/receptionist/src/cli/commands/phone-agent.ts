// `cardea phone-agent options|publish|remove|show` (s28-phone-agent, PANT-3646): thin wrappers over the
// `phone_agent.*` operations. The agent is chosen with `cardea settings adapter <slug> phone_agent <adapter>`.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  phoneAgentOptionsOperation,
  phoneAgentPublishOperation,
  phoneAgentRemoveOperation,
  phoneAgentShowOperation,
} from '../../operations/ops/phone-agent.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const agent = program
    .command('phone-agent')
    .description('A voice agent another company runs on a number, with Cardea writing its instructions.');
  registerOperationCommand(agent, phoneAgentOptionsOperation, { name: 'options', arguments: [slug] });
  registerOperationCommand(agent, phoneAgentShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(agent, phoneAgentPublishOperation, {
    name: 'publish',
    arguments: [slug],
    options: [
      {
        flags: '--voice <id>',
        field: 'voice',
        description: 'the voice the agent speaks with (see phone-agent options)',
      },
      {
        flags: '--number <e164>',
        field: 'number',
        description: 'one of the numbers already in the account, such as +15555550142',
      },
    ],
  });
  registerOperationCommand(agent, phoneAgentRemoveOperation, { name: 'remove', arguments: [slug] });
}
