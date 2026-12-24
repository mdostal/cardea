// `cardea desk …` (S13.16 PANT-3239, S13.17 PANT-3240, S13.19 PANT-3242, D103): thin wrappers over the desk rule operations; no logic here.
import type { Command } from 'commander';
import { type CommandOptionSpec, parseYesNo, registerOperationCommand } from '../../operations/commander.js';
import {
  deskBacklogListOperation,
  deskBacklogReportOperation,
  deskConnectionConfigureOperation,
  deskConnectionShowOperation,
  deskItemShowOperation,
  deskPasteOperation,
  deskRulesSetOperation,
  deskRulesShowOperation,
  deskScreenResolveOperation,
} from '../../operations/ops/desk.js';

export function registerCommands(program: Command): void {
  const desk = program
    .command('desk')
    .description("This install's shared desk: which receptionist an arrival goes to.");
  const rules = desk
    .command('rules')
    .description('The ordered desk rules; a change is a proposal a person approves with a code at this terminal.');
  registerOperationCommand(rules, deskRulesShowOperation, { name: 'show' });
  registerOperationCommand(rules, deskRulesSetOperation, {
    name: 'set',
    options: [
      {
        flags: '--base-revision <n>',
        field: 'base_revision',
        description: 'the revision `cardea desk rules show` printed; the proposal applies only while it is active',
        parse: (value: string) => Number(value),
      },
      {
        flags: '--file <path>',
        field: 'proposal',
        description: 'a JSON file holding { "rules": [...], "default": "<receptionist>" }',
        read: 'json-file',
      },
    ],
  });
  const connection = desk
    .command('connection')
    .description(
      "This install's shared connections: one LinkedIn connection (enrolling it asks for its signing key here) and one call line.",
    );
  const provider = {
    flags: '--provider <provider>',
    field: 'provider',
    description: 'linkedin (the default) or call',
  };
  registerOperationCommand(connection, deskConnectionShowOperation, { name: 'show', options: [provider] });
  registerOperationCommand(connection, deskConnectionConfigureOperation, {
    name: 'configure',
    arguments: [{ name: 'mode', field: 'mode', description: 'connect or disconnect' }],
    options: [
      {
        flags: '--account <label>',
        field: 'account',
        description: 'your own label for the LinkedIn account, or the receptionist whose number is the call line',
      },
      provider,
    ],
  });
  registerOperationCommand(desk, deskPasteOperation, {
    name: 'paste',
    arguments: [
      { name: 'profile', field: 'profile', description: 'LinkedIn profile address' },
      { name: 'name', field: 'name', description: 'sender name' },
      { name: 'text', field: 'text', description: 'pasted message' },
    ],
    options: [
      {
        flags: '--submission <id>',
        field: 'submission',
        description: 'your id for this paste; the same id is never routed twice',
      },
    ],
  });
  const item = desk.command('item').description('One routed arrival and its history.');
  registerOperationCommand(item, deskItemShowOperation, {
    name: 'show',
    arguments: [{ name: 'id', field: 'id', description: 'the desk item id, from cardea desk paste' }],
  });
  const screen = desk.command('screen').description('Suspected arrivals a cautious screener holds for your own check.');
  registerOperationCommand(screen, deskScreenResolveOperation, {
    name: 'resolve',
    arguments: [
      { name: 'id', field: 'id', description: 'the desk item id' },
      { name: 'finding', field: 'finding', description: 'confirmed, impersonation or unconfirmed' },
    ],
    options: [
      {
        flags: '--check <how>',
        field: 'check',
        description:
          'how you checked: published_directory, contact_on_file or in_person (never details from the message)',
      },
      {
        flags: '--reason <why>',
        field: 'reason',
        description: 'why it stays unsure: proof_missing, proof_conflicting, refused, ambiguous or timeout',
      },
    ],
  });
  const backlog = desk
    .command('backlog')
    .description('Every desk item with who routed, screened or decided it; the whole install only.');
  const filters: CommandOptionSpec[] = [
    { flags: '--category <category>', field: 'category', description: 'scam, lead, reverse_call_check or other' },
    {
      flags: '--waiting <yes|no>',
      field: 'waiting',
      description: 'only items waiting on you (yes) or not (no)',
      parse: parseYesNo,
    },
    { flags: '--cursor <cursor>', field: 'cursor', description: 'the next cursor a previous page printed' },
    {
      flags: '--limit <n>',
      field: 'limit',
      description: 'items per page (1 to 100, default 50)',
      parse: (value: string) => Number(value),
    },
  ];
  registerOperationCommand(backlog, deskBacklogListOperation, { name: 'list', options: filters });
  registerOperationCommand(backlog, deskBacklogReportOperation, {
    name: 'report',
    options: [
      { flags: '--day <YYYY-MM-DD>', field: 'day', description: 'the UTC day to report (default yesterday)' },
      ...filters,
    ],
  });
}
