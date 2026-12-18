// `cardea policy …`: thin wrappers over the calendar policy operations (S13.5, PANT-2938). The policy is
// read from the operator's own file; its text, never its path, is what an approval stores.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { policyImportOperation, policyShowOperation } from '../../operations/ops/policy.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const policy = program
    .command('policy')
    .description('Import and show a receptionist’s calendar policy: blocks, booking tiers and pages, fallbacks.');
  registerOperationCommand(policy, policyImportOperation, {
    name: 'import',
    arguments: [slug],
    options: [
      {
        flags: '--file <file>',
        field: 'yaml',
        description: 'the policy file (YAML); see examples/calendar-policy.example.yaml',
        read: 'text',
      },
    ],
  });
  registerOperationCommand(policy, policyShowOperation, { name: 'show', arguments: [slug] });
}
