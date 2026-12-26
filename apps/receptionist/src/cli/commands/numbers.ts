// `cardea numbers list|search|buy|bind|assistant|label|move|release`, `cardea numbers existing list|add|verify|retire` and `cardea tunnel status`: thin wrappers over the numbers and
// tunnel operations (s1-wizard-e2e); no logic here.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { numbersAssistantOperation } from '../../operations/ops/assistants.js';
import {
  EXISTING_NUMBERS_COMMAND,
  existingNumbersAddOperation,
  existingNumbersListOperation,
  existingNumbersRetireOperation,
  existingNumbersVerifyOperation,
} from '../../operations/ops/existing-numbers.js';
import {
  NUMBERS_COMMAND,
  numbersBindOperation,
  numbersBuyOperation,
  numbersLabelOperation,
  numbersListOperation,
  numbersMoveOperation,
  numbersReleaseOperation,
  numbersSearchOperation,
  tunnelStatusOperation,
} from '../../operations/ops/numbers.js';

const repeat = (value: string, previous: unknown): string[] => [
  ...(Array.isArray(previous) ? (previous as string[]) : []),
  value,
];

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const country = { flags: '--country <code>', field: 'country', description: 'two-letter country code (default US)' };

export function registerCommands(program: Command): void {
  const numbers = program
    .command(NUMBERS_COMMAND)
    .description("The install's phone numbers: list, search, buy, bind, move, let go.");
  const ownNumber = { name: 'number', field: 'number', description: 'the number, in international form' };
  registerOperationCommand(numbers, numbersListOperation, {
    name: 'list',
    options: [{ flags: '--receptionist <slug>', field: 'slug', description: 'only the numbers of this receptionist' }],
  });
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
  // The assistant the line names for its calls (PANT-3337).
  registerOperationCommand(numbers, numbersAssistantOperation, {
    name: 'assistant',
    arguments: [slugArg],
    options: [
      { flags: '--assistant <assistant>', field: 'assistant', description: 'an assistant the role allows' },
      { flags: '--clear', field: 'clear', description: "back to the role's default assistant" },
      { flags: '--number <number>', field: 'number', description: 'for this number only' },
      {
        flags: '--other <assistant>',
        field: 'others',
        description: 'another that takes turns on that number (repeat for more)',
        parse: repeat,
      },
    ],
  });
  registerOperationCommand(numbers, numbersLabelOperation, {
    name: 'label',
    arguments: [slugArg, ownNumber],
    options: [
      { flags: '--label <text>', field: 'label', description: 'a short name for your own list' },
      { flags: '--clear', field: 'clear', description: 'take the label off' },
    ],
  });
  registerOperationCommand(numbers, numbersMoveOperation, {
    name: 'move',
    arguments: [
      slugArg,
      ownNumber,
      { name: 'to', field: 'to', description: 'the receptionist that answers it from then on' },
    ],
  });
  registerOperationCommand(numbers, numbersReleaseOperation, { name: 'release', arguments: [slugArg, ownNumber] });

  // The operator's old lines, forwarded or ported to the receptionist's number (s11-one-phone).
  const existing = numbers
    .command(EXISTING_NUMBERS_COMMAND)
    .description("Bring the operator's existing numbers to the receptionist: forward or port, test, retire.");
  const oldLine = { name: 'number', field: 'number', description: 'the old number, in international form' };
  registerOperationCommand(existing, existingNumbersListOperation, { name: 'list', arguments: [slugArg] });
  registerOperationCommand(existing, existingNumbersAddOperation, {
    name: 'add',
    arguments: [slugArg, oldLine],
    options: [
      { flags: '--label <text>', field: 'label', description: 'a short name for the line' },
      { flags: '--carrier <kind>', field: 'carrier', description: 'gsm, verizon, voip or other (default other)' },
      { flags: '--how <how>', field: 'how', description: 'forward (default) or port' },
    ],
  });
  registerOperationCommand(existing, existingNumbersVerifyOperation, {
    name: 'verify',
    arguments: [slugArg, oldLine],
    options: [
      {
        flags: '--from <number>',
        field: 'from',
        description: 'the phone you will call the old number from, in international form',
      },
    ],
  });
  registerOperationCommand(existing, existingNumbersRetireOperation, { name: 'retire', arguments: [slugArg, oldLine] });

  const tunnel = program.command('tunnel').description('How callers reach this install.');
  registerOperationCommand(tunnel, tunnelStatusOperation, { name: 'status' });
}
