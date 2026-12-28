// `cardea conversations …`: thin wrappers over the reads across receptionists (PANT-3747).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  conversationsFindOperation,
  conversationsListOperation,
  conversationsPeopleOperation,
} from '../../operations/ops/conversations.js';

const repeated = (value: string, previous: unknown): string[] => [
  ...(Array.isArray(previous) ? (previous as string[]) : []),
  value,
];

const filters = [
  {
    flags: '--receptionist <slug>',
    field: 'receptionists',
    description: 'only this receptionist (repeatable; default all)',
    parse: repeated,
  },
  { flags: '--line <id>', field: 'line', description: 'only calls to this phone line, by its id in numbers list' },
  {
    flags: '--since <time>',
    field: 'since',
    description: 'ended at this time or later, for example 2026-12-01T00:00:00Z',
  },
  { flags: '--until <time>', field: 'until', description: 'ended before this time' },
  { flags: '--search <words>', field: 'search', description: 'words of a name, a number or what it was about' },
  { flags: '--limit <n>', field: 'limit', description: 'at most this many (1-200, default 50)' },
  { flags: '--cursor <cursor>', field: 'cursor', description: 'the next of the page before' },
];

export function registerCommands(program: Command): void {
  const conversations = program
    .command('conversations')
    .description('Read the conversations of all your receptionists in one list, and who called.');
  registerOperationCommand(conversations, conversationsListOperation, {
    name: 'list',
    options: [
      ...filters,
      {
        flags: '--type <type>',
        field: 'types',
        description: 'call, missed, message, meeting, text or test (repeatable; default all but test)',
        parse: repeated,
      },
    ],
  });
  registerOperationCommand(conversations, conversationsPeopleOperation, { name: 'people', options: filters });
  registerOperationCommand(conversations, conversationsFindOperation, {
    name: 'find',
    arguments: [{ name: 'id', field: 'id', description: 'the id of a call, message, meeting, booking or mail thread' }],
  });
}
