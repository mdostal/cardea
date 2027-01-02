// `cardea mail …` (PANT-5010): thin wrappers over `mail.search` and `mail.thread`. With --json they print the same
// marked data as the API and MCP, the mail text under `untrusted`.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { mailSearchOperation, mailThreadOperation } from '../../operations/ops/mail.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const connection = {
  flags: '--connection <key>',
  field: 'connection',
  description: 'the mail connection (channel.gmail, channel.imap:<account>); the only one without it',
} as const;

export function registerCommands(program: Command): void {
  const mail = program.command('mail').description("Search a receptionist's connected mailbox, old mail included.");
  registerOperationCommand(mail, mailSearchOperation, {
    name: 'search',
    envelopeJson: true,
    arguments: [slugArg],
    options: [
      { flags: '--words <text>', field: 'words', description: 'words anywhere in a mail' },
      { flags: '--from <sender>', field: 'from', description: 'an address or a name of the sender' },
      { flags: '--after <day>', field: 'after', description: 'the first day to include, YYYY-MM-DD' },
      { flags: '--before <day>', field: 'before', description: 'the last day to include, YYYY-MM-DD' },
      { flags: '--limit <n>', field: 'limit', description: 'at most this many (1-50, default 20)' },
      { flags: '--page <next>', field: 'page', description: 'the next of the page before' },
      connection,
    ],
  });
  registerOperationCommand(mail, mailThreadOperation, {
    name: 'thread',
    envelopeJson: true,
    arguments: [
      slugArg,
      { name: 'thread', field: 'thread', description: 'the thread of a row cardea mail search listed' },
    ],
    options: [connection],
  });
}
