// `cardea insights show`: a thin wrapper over the figures of every receptionist (PANT-3892).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { insightsShowOperation } from '../../operations/ops/insights.js';
import { scopeOptions } from './conversations.js';

export function registerCommands(program: Command): void {
  const insights = program.command('insights').description('What each of your receptionists did, in figures.');
  registerOperationCommand(insights, insightsShowOperation, { name: 'show', options: scopeOptions });
}
