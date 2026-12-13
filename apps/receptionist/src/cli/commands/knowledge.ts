// `cardea knowledge public <slug>`: a thin wrapper over the `knowledge.public` operation.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { knowledgePublicOperation } from '../../operations/ops/knowledge.js';

export function registerCommands(program: Command): void {
  const knowledge = program.command('knowledge').description('What a receptionist knows.');
  registerOperationCommand(knowledge, knowledgePublicOperation, {
    name: 'public',
    arguments: [{ name: 'slug', field: 'slug', description: 'the receptionist' }],
  });
}
