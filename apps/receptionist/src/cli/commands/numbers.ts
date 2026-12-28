// `cardea numbers list|assign|release|name-lookup|fallback|search|buy|bind|assistant`, `cardea numbers existing list|add|verify|retire` and `cardea tunnel status`: thin wrappers over the numbers and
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
  numbersSearchOperation,
  tunnelStatusOperation,
} from '../../operations/ops/numbers.js';
import { assignLine, fallbackLine, listLines, nameLookupLine, releaseLine } from '../../operations/ops/phone-lines.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const country = { flags: '--country <code>', field: 'country', description: 'two-letter country code (default US)' };

export function registerCommands(program: Command): void {
  const numbers = program
    .command(NUMBERS_COMMAND)
    .description('The phone numbers: list, search, buy, say who answers, move, let go.');
  const line = { name: 'number', field: 'number', description: 'the number, in international form' };
  registerOperationCommand(numbers, listLines, { name: 'list' });
  registerOperationCommand(numbers, releaseLine, { name: 'release', arguments: [line] });
  // The caller's registered name (CNAM, PANT-3641): billed per call by the phone company, so off unless turned on.
  registerOperationCommand(numbers, nameLookupLine, {
    name: 'name-lookup',
    arguments: [line, { name: 'state', field: 'state', description: 'on or off' }],
  });
  // The address the phone company asks when Cardea cannot be reached (PANT-3654).
  registerOperationCommand(numbers, fallbackLine, {
    name: 'fallback',
    arguments: [line, { name: 'address', field: 'address', description: 'an https address of your own, or off' }],
  });
  registerOperationCommand(numbers, assignLine, {
    name: 'assign',
    arguments: [line, { name: 'receptionist', field: 'receptionist', description: 'the receptionist that answers it' }],
    options: [
      { flags: '--assistant <assistant>', field: 'assistant', description: 'who answers by default' },
      {
        flags: '--other <assistant>',
        field: 'others',
        description: 'another that takes turns with it (repeat for more)',
        parse: (value: string, previous: unknown) => [...(Array.isArray(previous) ? previous : []), value],
      },
      { flags: '--label <text>', field: 'label', description: 'a short name for your own list' },
    ],
  });
  registerOperationCommand(numbers, numbersSearchOperation, {
    name: 'search',
    arguments: [slugArg],
    options: [
      { ...country, description: 'two-letter country code (default: near the company, else US)' },
      { flags: '--area-code <digits>', field: 'area_code', description: 'only numbers in this area code' },
      { flags: '--town <name>', field: 'town', description: 'only numbers of this town' },
      { flags: '--state <state>', field: 'region', description: 'only numbers of this state or province, such as IL' },
      { flags: '--contains <digits>', field: 'contains', description: 'only numbers with these digits, or a word' },
      { flags: '--toll-free', field: 'toll_free', description: 'only toll free numbers' },
      { flags: '--more <value>', field: 'more', description: 'the next ones: the value "more" of the answer before' },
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
    ],
  });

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
