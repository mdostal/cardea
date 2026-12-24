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
import {
  contactsCardRemoveOperation,
  contactsCardSetOperation,
  contactsCardShowOperation,
} from '../../operations/ops/contacts-card.js';
import { contactsImportOperation } from '../../operations/ops/contacts-import.js';
import { contactsListOperation } from '../../operations/ops/contacts-list.js';
import {
  contactsIdentitiesLinkOperation,
  contactsIdentitiesListOperation,
  contactsIdentitiesUnlinkOperation,
} from '../../operations/ops/contacts-links.js';
import {
  contactsOutboxDropOperation,
  contactsOutboxListOperation,
  contactsOutboxSendOperation,
} from '../../operations/ops/contacts-outbox.js';
import { contactsSinkProposeOperation, contactsSinkShowOperation } from '../../operations/ops/contacts-sink.js';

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
  registerOperationCommand(contacts, contactsListOperation, {
    name: 'list',
    arguments: [slugArg],
    options: [
      { flags: '--search <words>', field: 'search', description: 'words of a name, an email or a number' },
      { flags: '--limit <n>', field: 'limit', description: 'at most this many people (1-200, default 50)' },
      { flags: '--offset <n>', field: 'offset', description: 'skip this many, for the next page' },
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
  const contactOpt = {
    flags: '--contact <id>',
    field: 'contact',
    description: 'the contact id, as cardea calls show prints it',
  } as const;
  const card = contacts
    .command('card')
    .description('See, correct, add or remove lines on the card remembered about a caller.');
  registerOperationCommand(card, contactsCardShowOperation, {
    name: 'show',
    arguments: [slugArg],
    options: [phone, email, contactOpt],
  });
  registerOperationCommand(card, contactsCardSetOperation, {
    name: 'set',
    arguments: [slugArg],
    options: [
      phone,
      email,
      contactOpt,
      { flags: '--line <id>', field: 'line', description: 'existing line id to correct' },
      {
        flags: '--kind <kind>',
        field: 'kind',
        description: 'identity, contact, preference, project, date, promise or other',
      },
      { flags: '--name <name>', field: 'name', description: 'short subject of the line' },
      { flags: '--value <value>', field: 'value', description: 'what is remembered' },
      { flags: '--on <date>', field: 'on', description: 'YYYY-MM-DD when the line is about one day' },
      { flags: '--done <date>', field: 'done', description: 'when the promise or project was finished' },
    ],
  });
  registerOperationCommand(card, contactsCardRemoveOperation, {
    name: 'remove',
    arguments: [slugArg],
    options: [phone, email, contactOpt, { flags: '--line <id>', field: 'line', description: 'line id to remove' }],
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
  const sink = contacts
    .command('sink')
    .description('Where a receptionist offers the people it meets: its contact book, or none.');
  registerOperationCommand(sink, contactsSinkShowOperation, { name: 'show', arguments: [slugArg] });
  registerOperationCommand(sink, contactsSinkProposeOperation, {
    name: 'propose',
    arguments: [slugArg],
    options: [
      { flags: '--name <name>', field: 'name', description: 'the name' },
      email,
      phone,
      { flags: '--linkedin <url>', field: 'linkedin', description: 'their LinkedIn profile address' },
      { flags: '--org <org>', field: 'org', description: 'their organization' },
      { flags: '--title <title>', field: 'title', description: 'their job title' },
      { flags: '--where <where>', field: 'where', description: 'where you met' },
      { flags: '--summary <text>', field: 'summary', description: 'one or two lines about them' },
      {
        flags: '--one-pager <url or file>',
        field: 'one_pager',
        read: 'url-or-file',
        description: 'their one-pager: the https address of a page, or a text, markdown or HTML file',
      },
    ],
  });
  const outbox = contacts
    .command('outbox')
    .description('The people waiting to be offered to the contact book: list them, send them, or drop them.');
  const target = {
    name: 'id',
    field: 'id',
    description: 'a proposal id from cardea contacts outbox list, or all',
  } as const;
  registerOperationCommand(outbox, contactsOutboxListOperation, {
    name: 'list',
    arguments: [slugArg],
    options: [{ flags: '--state <state>', field: 'state', description: 'waiting, sent, dropped or failed' }],
  });
  registerOperationCommand(outbox, contactsOutboxSendOperation, { name: 'send', arguments: [slugArg, target] });
  registerOperationCommand(outbox, contactsOutboxDropOperation, { name: 'drop', arguments: [slugArg, target] });
}
