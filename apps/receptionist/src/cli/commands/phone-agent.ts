// `cardea phone-agent publish|remove|show` (s28-phone-agent): thin wrappers over the `phone_agent.*` operations.
// The agent is chosen with `cardea settings adapter <slug> phone_agent <adapter>`.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  phoneAgentPublishOperation,
  phoneAgentRemoveOperation,
  phoneAgentShowOperation,
} from '../../operations/ops/phone-agent.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const agent = program
    .command('phone-agent')
    .description('A voice agent another company runs on a number, with Cardea writing its instructions.');
  registerOperationCommand(agent, phoneAgentShowOperation, { name: 'show', arguments: [slug] });
  registerOperationCommand(agent, phoneAgentPublishOperation, { name: 'publish', arguments: [slug] });
  registerOperationCommand(agent, phoneAgentRemoveOperation, { name: 'remove', arguments: [slug] });
}
