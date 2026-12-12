// `cardea calls …`: thin wrappers over the calls operations (s1-call-records-ops).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { callsListOperation, callsShowOperation } from '../../operations/ops/calls.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const calls = program.command('calls').description("Read a receptionist's call records.");
  registerOperationCommand(calls, callsListOperation, { name: 'list', arguments: [slugArg] });
  registerOperationCommand(calls, callsShowOperation, {
    name: 'show',
    arguments: [slugArg, { name: 'id', field: 'id', description: 'the call id, from cardea calls list' }],
  });
}
