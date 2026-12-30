// `cardea replies ...`: thin wrappers over the held replies operations (s6-replies-that-wait, D27).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { dmConfigure, linkedinMarkSentOperation, linkedinPasteOperation } from '../../operations/ops/linkedin.js';
import { outreachMark, outreachUnmark } from '../../operations/ops/outreach.js';
import {
  repliesApproveOperation,
  repliesDropOperation,
  repliesEditOperation,
  repliesListOperation,
  repliesShowOperation,
} from '../../operations/ops/replies.js';
import { threadsOwnerSetOperation, threadsOwnerShowOperation } from '../../operations/ops/threads.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the held reply id, from cardea replies list' } as const;
const text = { name: 'text', field: 'text', description: 'the edited reply text' } as const;

export function registerCommands(program: Command): void {
  const outreach = program.command('outreach').description('Leave people to other outreach tools.');
  const person = { name: 'person', field: 'person', description: 'email or LinkedIn profile URL' } as const;
  registerOperationCommand(outreach, outreachMark, { name: 'mark', arguments: [slug, person] });
  registerOperationCommand(outreach, outreachUnmark, { name: 'unmark', arguments: [slug, person] });
  const threads = program.command('threads').description('Who answers each mail thread.');
  const owner = threads.command('owner').description('Show or set who answers a mail thread.');
  const connection = {
    flags: '--connection <key>',
    field: 'connection',
    description: 'channel.gmail, or channel.gmail:<account> for another account',
  };
  registerOperationCommand(owner, threadsOwnerShowOperation, {
    name: 'show',
    arguments: [slug],
    options: [connection, { flags: '--thread <id>', field: 'thread', description: 'one thread' }],
  });
  registerOperationCommand(owner, threadsOwnerSetOperation, {
    name: 'set',
    arguments: [
      slug,
      { name: 'thread', field: 'thread', description: 'the thread id, from cardea threads owner show' },
      { name: 'owner', field: 'owner', description: 'cardea, other_tool or operator' },
    ],
    options: [connection],
  });
  registerOperationCommand(program.command('dm').description('Local direct messages.'), dmConfigure, {
    name: 'configure',
    arguments: [slug, { name: 'mode', field: 'mode', description: 'connect or disconnect' }],
  });
  const linkedin = program.command('linkedin').description('Draft replies for manual sending on LinkedIn.');
  registerOperationCommand(linkedin, linkedinPasteOperation, {
    name: 'paste',
    arguments: [
      slug,
      { name: 'profile', field: 'profile', description: 'LinkedIn profile address' },
      { name: 'name', field: 'name', description: 'sender name' },
      { name: 'text', field: 'text', description: 'pasted message' },
    ],
  });
  registerOperationCommand(linkedin, linkedinMarkSentOperation, { name: 'mark-sent', arguments: [slug, id] });
  const replies = program.command('replies').description('List, show, approve, edit and drop held replies.');
  registerOperationCommand(replies, repliesListOperation, {
    name: 'list',
    arguments: [slug],
    options: [{ flags: '--state <state>', field: 'state', description: 'filter by state: held, sent, or dropped' }],
  });
  registerOperationCommand(replies, repliesShowOperation, { name: 'show', arguments: [slug, id] });
  registerOperationCommand(replies, repliesApproveOperation, {
    name: 'approve',
    arguments: [slug, id],
    options: [
      { flags: '--text <text>', field: 'text', description: 'optional edited text to send instead of the draft' },
      {
        flags: '--seen <mark>',
        field: 'seen',
        description: 'you read what they wrote since: the mark from cardea replies show',
      },
    ],
  });
  registerOperationCommand(replies, repliesEditOperation, { name: 'edit', arguments: [slug, id, text] });
  registerOperationCommand(replies, repliesDropOperation, { name: 'drop', arguments: [slug, id] });
}
