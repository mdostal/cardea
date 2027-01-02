// `cardea conversations …` and `cardea insights …`: thin wrappers over the reads across receptionists (PANT-3747,
// PANT-3892), which are narrowed by the same options.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  CONVERSATION_MARKS,
  conversationsFindOperation,
  conversationsListOperation,
  conversationsPeopleOperation,
  conversationsSearchOperation,
} from '../../operations/ops/conversations.js';
import { insightsShowOperation } from '../../operations/ops/insights.js';

const repeated = (value: string, previous: unknown): string[] => [
  ...(Array.isArray(previous) ? (previous as string[]) : []),
  value,
];

/** Whose, which line and when. */
const scopeOptions = [
  {
    flags: '--receptionist <slug>',
    field: 'slugs',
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
  {
    flags: '--time-zone <name>',
    field: 'time_zone',
    description: 'the clock for hours and days, for example Europe/Amsterdam (default this computer)',
  },
];

const filters = [
  ...scopeOptions,
  {
    flags: '--only <mark>',
    field: 'only',
    description: `only those with this mark: ${CONVERSATION_MARKS.join(', ')}`,
  },
  { flags: '--from-hour <hour>', field: 'from_hour', description: 'ended from this hour of the day (0-23)' },
  { flags: '--to-hour <hour>', field: 'to_hour', description: 'ended before this hour of the day (1-24)' },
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
        description:
          'call, missed, message, meeting, typed, test, spam or archived (repeatable; default all but test, spam and archived)',
        parse: repeated,
      },
    ],
  });
  registerOperationCommand(conversations, conversationsPeopleOperation, { name: 'people', options: filters });
  registerOperationCommand(conversations, conversationsFindOperation, {
    name: 'find',
    arguments: [{ name: 'id', field: 'id', description: 'the id of a call, message, meeting, booking or mail thread' }],
  });

  registerOperationCommand(conversations, conversationsSearchOperation, {
    name: 'search',
    arguments: [{ name: 'words', field: 'words', description: 'words of a line, in any order; parts of words count' }],
    options: [
      ...filters.filter(({ field }) => field !== 'search'),
      {
        flags: '--type <type>',
        field: 'types',
        description:
          'call, missed, message, meeting, typed, test, spam or archived (repeatable; default all but test, spam and archived)',
        parse: repeated,
      },
    ],
  });

  const insights = program.command('insights').description('What each of your receptionists did, in figures.');
  registerOperationCommand(insights, insightsShowOperation, { name: 'show', options: scopeOptions });
}
