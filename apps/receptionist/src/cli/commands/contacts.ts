// `cardea contacts …`: thin wrappers over the contacts operations (M5-K). Contacts live in the
// selected memory adapter's knowledge graph and are always private.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  contactsAddOperation,
  contactsFindOperation,
  contactsLinkOperation,
  contactsShowOperation,
} from '../../operations/ops/contacts.js';
import { contactsImportOperation } from '../../operations/ops/contacts-import.js';
import {
  contactsIdentitiesLinkOperation,
  contactsIdentitiesListOperation,
  contactsIdentitiesUnlinkOperation,
} from '../../operations/ops/contacts-links.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const email = { flags: '--email <email>', field: 'email', description: 'the email address' } as const;
const phone = { flags: '--phone <phone>', field: 'phone', description: 'the phone number' } as const;
const domain = { flags: '--domain <domain>', field: 'domain', description: "the organization's domain" } as const;

export function registerCommands(program: Command): void {
  const contacts = program
    .command('contacts')
    .description("Manage the people and organizations in a receptionist's knowledge graph.");
  registerOperationCommand(contacts, contactsAddOperation, {
    name: 'add',
    arguments: [slugArg],
    options: [
      { flags: '--kind <kind>', field: 'kind', description: 'person or organization (default person)' },
      { flags: '--name <name>', field: 'name', description: 'the name' },
      email,
      phone,
      domain,
    ],
  });
  registerOperationCommand(contacts, contactsShowOperation, {
    name: 'show',
    arguments: [slugArg],
    options: [email, phone, domain],
  });
  registerOperationCommand(contacts, contactsFindOperation, {
    name: 'find',
    arguments: [slugArg],
    options: [email, phone, domain, { flags: '--name <words>', field: 'name', description: 'words in the name' }],
  });
  registerOperationCommand(contacts, contactsLinkOperation, {
    name: 'link',
    arguments: [slugArg, { name: 'rel', field: 'rel', description: 'works_at or relates_to_operator' }],
    options: [
      email,
      phone,
      {
        flags: '--value <value>',
        field: 'value',
        description: 'client, past_client, partner, colleague, vendor, friend, imported or unknown',
      },
      { flags: '--org-domain <domain>', field: 'org_domain', description: 'works_at: the organization, by domain' },
      { flags: '--org-name <name>', field: 'org_name', description: 'works_at: the organization, by name' },
      { flags: '--valid-from <date>', field: 'valid_from', description: 'YYYY-MM-DD the relation began' },
      { flags: '--valid-to <date>', field: 'valid_to', description: 'YYYY-MM-DD the relation ended' },
    ],
  });
  const identities = contacts
    .command('identities')
    .description('Link accounts on text channels to the people who call, and undo it.');
  registerOperationCommand(identities, contactsIdentitiesListOperation, { name: 'list', arguments: [slugArg] });
  registerOperationCommand(identities, contactsIdentitiesLinkOperation, {
    name: 'link',
    arguments: [slugArg],
    options: [
      phone,
      email,
      { flags: '--channel <adapter>', field: 'channel', description: 'the text channel, for example channel.example' },
      { flags: '--external-id <id>', field: 'external_id', description: "the person's account id on that channel" },
    ],
  });
  registerOperationCommand(identities, contactsIdentitiesUnlinkOperation, {
    name: 'unlink',
    arguments: [slugArg, { name: 'account', field: 'account', description: 'the account id that list shows' }],
  });
  registerOperationCommand(contacts, contactsImportOperation, {
    name: 'import',
    arguments: [
      slugArg,
      {
        name: 'file',
        field: 'file',
        description: 'a CSV or vCard (.vcf) file (at most 10 MB, 20,000 rows)',
        read: 'text-file',
        maxBytes: 10 * 1024 * 1024,
      },
    ],
    options: [
      { flags: '--format <format>', field: 'format', description: 'csv or vcard (default: from file name)' },
      {
        flags: '--map <mapping>',
        field: 'map',
        description: 'CSV column mapping: name=...,email=...,phone=...,org=...',
      },
      { flags: '--dry-run', field: 'dry_run', description: 'show what would change; write nothing' },
    ],
  });
}
