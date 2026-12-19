// `cardea quarantine ...`, `cardea inbound list` and `cardea inbound cheatsheet`: thin wrappers over the
// quarantine operations (PANT-2942, S13.7), the Inbox operation (PANT-2943, S13.12) and the pre-call
// cheatsheet (PANT-2946, S13.8), D27.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { inboundCheatsheetOperation } from '../../operations/ops/cheatsheet.js';
import { inboundListOperation } from '../../operations/ops/inbound.js';
import {
  quarantineAddOperation,
  quarantineListOperation,
  quarantineReleaseOperation,
  quarantineShowOperation,
} from '../../operations/ops/quarantine.js';
import {
  demoteOperation,
  inboundReportOperation,
  promoteOperation,
  trustListOperation,
} from '../../operations/ops/trust.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the quarantine id, from cardea quarantine list' } as const;

export function registerCommands(program: Command): void {
  const quarantine = program
    .command('quarantine')
    .description('List, show, add and release messages quarantined for scam signals.');
  registerOperationCommand(quarantine, quarantineListOperation, {
    name: 'list',
    arguments: [slug],
    options: [{ flags: '--state <state>', field: 'state', description: 'filter by state: quarantined or released' }],
  });
  registerOperationCommand(quarantine, quarantineShowOperation, { name: 'show', arguments: [slug, id] });
  registerOperationCommand(quarantine, quarantineReleaseOperation, { name: 'release', arguments: [slug, id] });
  registerOperationCommand(quarantine, quarantineAddOperation, {
    name: 'add',
    arguments: [slug, { name: 'thread', field: 'thread', description: 'the thread id, from cardea inbound list' }],
    options: [
      {
        flags: '--connection <connection>',
        field: 'connection',
        description: 'the connection: channel.gmail (default), or channel.gmail:<account>',
      },
    ],
  });

  const inbound = program.command('inbound').description('The inbound threads a receptionist triaged (the Inbox).');
  registerOperationCommand(inbound, inboundReportOperation, {
    name: 'report',
    arguments: [slug],
    options: [{ flags: '--day <day>', field: 'day', description: 'UTC day (YYYY-MM-DD)' }],
  });
  const trust = program.command('trust').description('Manage earned trust per route and reply kind.');
  registerOperationCommand(trust, trustListOperation, { name: 'list', arguments: [slug] });
  const args = [
    slug,
    { name: 'route', field: 'route', description: 'the triage route' },
    { name: 'kind', field: 'kind', description: 'text or link' },
  ] as const;
  registerOperationCommand(trust, promoteOperation, { name: 'promote', arguments: [...args] });
  registerOperationCommand(trust, demoteOperation, { name: 'demote', arguments: [...args] });
  registerOperationCommand(inbound, inboundListOperation, {
    name: 'list',
    arguments: [slug],
    options: [
      {
        flags: '--lane <lane>',
        field: 'lane',
        description: 'only threads in this lane: open, waiting, sent or quarantined',
      },
    ],
  });
  registerOperationCommand(inbound, inboundCheatsheetOperation, {
    name: 'cheatsheet',
    arguments: [slug, { name: 'thread', field: 'thread', description: 'the thread id, from cardea inbound list' }],
    options: [
      {
        flags: '--connection <connection>',
        field: 'connection',
        description: 'the connection: channel.gmail (default), or channel.gmail:<account>',
      },
    ],
  });
}
