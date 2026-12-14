// `cardea meetings …`: thin wrappers over the meetings operations (meetings plan 4.10). The link or the
// number and digits of `join` are typed at the prompt or read from a file: never on a command line,
// which stays in the shell's history and shows in the list of processes.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  meetingsApproveOperation,
  meetingsDeclineOperation,
  meetingsJoinersAddOperation,
  meetingsJoinersRemoveOperation,
  meetingsJoinOperation,
  meetingsLeaveOperation,
  meetingsListOperation,
  meetingsOpenOperation,
  meetingsShowOperation,
} from '../../operations/ops/meetings.js';
import { meetingsSyncOperation } from '../../operations/ops/meetings-sync.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the meeting id, from cardea meetings list' } as const;
const adapter = {
  name: 'adapter',
  field: 'adapter',
  description: 'the id of an adapter that joins meetings, for example channel.example',
} as const;

export function registerCommands(program: Command): void {
  const meetings = program.command('meetings').description('See, approve, join and leave meetings.');
  registerOperationCommand(meetings, meetingsListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(meetings, meetingsSyncOperation, { name: 'sync', arguments: [slug] });
  registerOperationCommand(meetings, meetingsShowOperation, { name: 'show', arguments: [slug, id] });
  registerOperationCommand(meetings, meetingsApproveOperation, { name: 'approve', arguments: [slug, id] });
  registerOperationCommand(meetings, meetingsDeclineOperation, { name: 'decline', arguments: [slug, id] });
  registerOperationCommand(meetings, meetingsJoinOperation, {
    name: 'join',
    arguments: [slug],
    options: [
      {
        flags: '--from <file>',
        field: 'way_in',
        description: 'a text file with the meeting link, or with the number and its digits; asked for without it',
        read: 'text',
      },
    ],
    ask: {
      field: 'way_in',
      question: 'The meeting link, or its number and digits (+14155550100,,0000000000#): ',
      missing: 'Pass --from <file> with the meeting link or number in it, or run this in an interactive terminal.',
    },
  });
  registerOperationCommand(meetings, meetingsLeaveOperation, {
    name: 'leave',
    arguments: [slug, id],
    options: [{ flags: '--handed-over', field: 'handed_over', description: 'you are in the meeting yourself now' }],
  });
  registerOperationCommand(meetings, meetingsOpenOperation, { name: 'open', arguments: [slug, id] });
  const joiners = meetings.command('joiners').description('Add and remove ways to join meetings by their link.');
  registerOperationCommand(joiners, meetingsJoinersAddOperation, {
    name: 'add',
    arguments: [slug, adapter],
    options: [
      {
        flags: '--settings <file>',
        field: 'settings',
        description: "a JSON file with the adapter's settings (never its secrets; those are asked for here)",
        read: 'json-file',
      },
    ],
  });
  registerOperationCommand(joiners, meetingsJoinersRemoveOperation, { name: 'remove', arguments: [slug, adapter] });
}
