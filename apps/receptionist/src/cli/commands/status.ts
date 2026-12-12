// `cardea status`: a thin wrapper over the `status.get` operation; no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { statusGetOperation } from '../../operations/ops/status.js';

export function registerCommands(program: Command): void {
  registerOperationCommand(program, statusGetOperation, { name: 'status' });
}
