// `cardea handover ...` and `cardea levels ...`: thin wrappers over the screening handover
// and contact knowledge level operations (D27, D54, D55, D58, D68).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  contactsLevelsListOperation,
  contactsLevelsSetOperation,
  handoverInOperation,
  handoverOutOperation,
  handoverShowOperation,
} from '../../operations/ops/handover.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;

export function registerCommands(program: Command): void {
  const handover = program
    .command('handover')
    .description('Hand people over for screening and hand them back with the outcome.');

  registerOperationCommand(handover, handoverInOperation, {
    name: 'in',
    arguments: [slug],
    options: [
      { flags: '--source <product>', field: 'source', description: 'calling product name' },
      { flags: '--person-name <name>', field: 'person_name', description: 'person display name' },
      { flags: '--email <email>', field: 'email', description: 'person email address' },
      { flags: '--phone <phone>', field: 'phone', description: 'person phone number' },
      { flags: '--profile <url>', field: 'profile', description: 'person LinkedIn profile URL' },
      { flags: '--asked-for <text>', field: 'asked_for', description: 'what the person asked for' },
      { flags: '--level <level>', field: 'level', description: 'initial knowledge level (default public)' },
    ],
  });

  registerOperationCommand(handover, handoverOutOperation, {
    name: 'out',
    arguments: [slug, { name: 'id', field: 'id', description: 'handover id' }],
    options: [
      {
        flags: '--outcome <outcome>',
        field: 'outcome',
        description: 'screening outcome: approved, booked, declined, message_taken, or not_a_fit',
      },
      { flags: '--reason <reason>', field: 'reason', description: 'why this outcome was reached' },
      { flags: '--level <level>', field: 'level', description: 'optional new knowledge level after screening' },
    ],
  });

  registerOperationCommand(handover, handoverShowOperation, {
    name: 'show',
    arguments: [slug, { name: 'id', field: 'id', description: 'handover id' }],
  });

  const levels = program.command('levels').description('List and update contact knowledge levels across the install.');
  const contactId = {
    flags: '--contact-id <id>',
    field: 'contact_id',
    description: 'install contact id (ct_...)',
  } as const;

  registerOperationCommand(levels, contactsLevelsListOperation, {
    name: 'list',
    arguments: [slug],
    options: [contactId, { flags: '--level <level>', field: 'level', description: 'filter by knowledge level id' }],
  });

  registerOperationCommand(levels, contactsLevelsSetOperation, {
    name: 'set',
    arguments: [slug],
    options: [
      contactId,
      { flags: '--person-name <name>', field: 'person_name', description: 'person display name' },
      { flags: '--email <email>', field: 'email', description: 'person email address' },
      { flags: '--phone <phone>', field: 'phone', description: 'person phone number' },
      { flags: '--profile <url>', field: 'profile', description: 'person LinkedIn profile URL' },
      { flags: '--level <level>', field: 'level', description: 'knowledge level id' },
      { flags: '--reason <reason>', field: 'reason', description: 'why the contact is at this level' },
    ],
  });
}
