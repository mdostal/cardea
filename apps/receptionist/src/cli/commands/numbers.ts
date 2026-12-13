// `cardea numbers search|buy|bind` and `cardea tunnel status`: thin wrappers over the numbers and
// tunnel operations (s1-wizard-e2e); no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  numbersBindOperation,
  numbersBuyOperation,
  numbersSearchOperation,
  tunnelStatusOperation,
} from '../../operations/ops/numbers.js';
import { NUMBERS_CAPABILITY } from '../../wizard/steps/core.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const country = { flags: '--country <code>', field: 'country', description: 'two-letter country code (default US)' };

export function registerCommands(program: Command): void {
  const numbers = program
    .command(NUMBERS_CAPABILITY)
    .description("Search, buy and bind a receptionist's phone number.");
  registerOperationCommand(numbers, numbersSearchOperation, {
    name: 'search',
    arguments: [slugArg],
    options: [
      country,
      { flags: '--area-code <digits>', field: 'area_code', description: 'only numbers in this area code' },
      { flags: '--contains <pattern>', field: 'contains', description: 'only numbers containing these digits' },
    ],
  });
  registerOperationCommand(numbers, numbersBuyOperation, {
    name: 'buy',
    arguments: [slugArg, { name: 'number', field: 'number', description: 'the number, in international form' }],
    options: [country],
  });
  registerOperationCommand(numbers, numbersBindOperation, { name: 'bind', arguments: [slugArg] });

  const tunnel = program.command('tunnel').description('How callers reach this install.');
  registerOperationCommand(tunnel, tunnelStatusOperation, { name: 'status' });
}
