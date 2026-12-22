// `cardea desk rules …` (S13.16, PANT-3239, D103): thin wrappers over the desk rule operations; no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { deskRulesSetOperation, deskRulesShowOperation } from '../../operations/ops/desk.js';

export function registerCommands(program: Command): void {
  const desk = program
    .command('desk')
    .description("This install's shared desk: which receptionist an arrival goes to.");
  const rules = desk
    .command('rules')
    .description('The ordered desk rules; a change is a proposal a person approves with a code at this terminal.');
  registerOperationCommand(rules, deskRulesShowOperation, { name: 'show' });
  registerOperationCommand(rules, deskRulesSetOperation, {
    name: 'set',
    options: [
      {
        flags: '--base-revision <n>',
        field: 'base_revision',
        description: 'the revision `cardea desk rules show` printed; the proposal applies only while it is active',
        parse: (value: string) => Number(value),
      },
      {
        flags: '--file <path>',
        field: 'proposal',
        description: 'a JSON file holding { "rules": [...], "default": "<receptionist>" }',
        read: 'json-file',
      },
    ],
  });
}
