// `cardea knowledge …`: thin wrappers over the knowledge operations (M5-K). Making an entry public
// is approval-required: at a terminal the command shows the exact text a caller could hear and asks.
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import { offerAnswering } from '../../operations/interactive/knowledge-answering.js';
import {
  knowledgeAddOperation,
  knowledgeImportOperation,
  knowledgeListOperation,
  knowledgePublicOperation,
  knowledgeRemoveOperation,
  knowledgeSearchOperation,
  knowledgeShowOperation,
  knowledgeUpdateOperation,
} from '../../operations/ops/knowledge.js';
import {
  knowledgeApproveOperation,
  knowledgeDraftOperation,
  knowledgeDraftsOperation,
} from '../../operations/ops/knowledge-draft.js';
import {
  knowledgeFactsAddOperation,
  knowledgeFactsDecideOperation,
  knowledgeFactsEditOperation,
  knowledgeFactsListOperation,
  knowledgeFactsShareOperation,
  knowledgeFactsTalkOperation,
  knowledgeFactsTextOperation,
  knowledgeLookDecideOperation,
  knowledgeSiteReadOperation,
  knowledgeSiteStopOperation,
} from '../../operations/ops/knowledge-facts.js';
import { knowledgePublishOperation, knowledgeScanOperation } from '../../operations/ops/knowledge-scan.js';

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const idArg = { name: 'id', field: 'id', description: 'the entry id, from cardea knowledge list' } as const;
const kinds = 'offer, faq, info or policy';
const tagsOption = {
  flags: '--tags <tags>',
  field: 'tags',
  description: 'comma-separated tags (at most 8); experience and network mark the two statement types',
} as const;

export function registerCommands(program: Command): void {
  const knowledge = program
    .command('knowledge')
    .description("Manage a receptionist's offers, FAQs, info, policies and experience and network statements.");
  registerOperationCommand(knowledge, knowledgeAddOperation, {
    name: 'add',
    arguments: [slugArg],
    options: [
      { flags: '--kind <kind>', field: 'kind', description: kinds },
      { flags: '--title <title>', field: 'title', description: 'the title (at most 200 characters)' },
      { flags: '--body <body>', field: 'body', description: 'the text (at most 4000 characters)' },
      { flags: '--level <id>', field: 'level', description: 'knowledge level' },
      { flags: '--contact-id <id>', field: 'contact_id', description: 'install contact id for a per-contact level' },
      { flags: '--id <id>', field: 'id', description: 'the entry id (default: from the title)' },
      tagsOption,
      { flags: '--public', field: 'public', description: 'callers may hear it; needs approval at the terminal' },
      { flags: '--answering', field: 'answering', description: 'also switch on answering from public entries' },
    ],
  });
  registerOperationCommand(knowledge, knowledgeDraftOperation, {
    name: 'draft',
    arguments: [slugArg],
    options: [
      {
        flags: '--from <url or file>',
        field: 'from',
        read: 'url-or-file',
        description: 'the https address of a page, or a text, markdown or HTML file',
      },
    ],
  });
  registerOperationCommand(knowledge, knowledgeDraftsOperation, { name: 'drafts', arguments: [slugArg] });
  registerOperationCommand(knowledge, knowledgeApproveOperation, {
    name: 'approve',
    arguments: [slugArg, { name: 'draft', field: 'draft', description: 'the list, from cardea knowledge drafts' }],
    options: [
      { flags: '--except <numbers>', field: 'except', description: 'leave these entries out, by number: 2,5' },
      { flags: '--answering', field: 'answering', description: 'also switch on answering from public entries' },
    ],
    after: offerAnswering,
  });
  registerOperationCommand(knowledge, knowledgeUpdateOperation, {
    name: 'update',
    arguments: [slugArg, idArg],
    options: [
      { flags: '--kind <kind>', field: 'kind', description: kinds },
      { flags: '--title <title>', field: 'title', description: 'the new title' },
      { flags: '--body <body>', field: 'body', description: 'the new text' },
      tagsOption,
      {
        flags: '--public',
        field: 'public',
        description: 'make it public; needs --kind, --title and --body and approval at the terminal',
      },
      { flags: '--private', field: 'private', description: 'make it private; confirmed' },
    ],
  });
  registerOperationCommand(knowledge, knowledgeListOperation, {
    name: 'list',
    arguments: [slugArg],
    options: [
      { flags: '--kind <kind>', field: 'kind', description: `only this kind: ${kinds}` },
      { flags: '--tag <tag>', field: 'tag', description: 'only entries with this tag' },
      { flags: '--public', field: 'public', description: 'only public entries' },
    ],
  });
  registerOperationCommand(knowledge, knowledgePublicOperation, { name: 'public', arguments: [slugArg] });
  registerOperationCommand(knowledge, knowledgeShowOperation, { name: 'show', arguments: [slugArg, idArg] });
  registerOperationCommand(knowledge, knowledgeSearchOperation, {
    name: 'search',
    arguments: [slugArg, { name: 'query', field: 'query', description: 'words to look for' }],
    options: [{ flags: '--limit <n>', field: 'limit', description: 'at most this many entries (1-20, default 10)' }],
  });
  registerOperationCommand(knowledge, knowledgeRemoveOperation, { name: 'remove', arguments: [slugArg, idArg] });
  registerOperationCommand(knowledge, knowledgeImportOperation, {
    name: 'import',
    arguments: [
      slugArg,
      { name: 'file', field: 'file', description: 'a YAML file: version: 1, entries: [...]', read: 'text-file' },
    ],
    options: [
      { flags: '--level <id>', field: 'level', description: 'default level for entries without a level' },
      { flags: '--dry-run', field: 'dry_run', description: 'show what would change; write nothing' },
      {
        flags: '--prune',
        field: 'prune',
        description: 'remove entries an earlier import of the same file name held that the file no longer has',
      },
    ],
  });
  registerSiteAndFacts(knowledge);
  registerOperationCommand(knowledge, knowledgeScanOperation, {
    name: 'scan',
    options: [
      {
        flags: '--from <address or file>',
        field: 'from',
        read: 'url-or-file',
        description: 'the https address of one page, or a text, Markdown or HTML file',
      },
      { flags: '--linked', field: 'linked', description: 'a page an earlier answer named: skip the sitemap' },
    ],
  });
  registerOperationCommand(knowledge, knowledgePublishOperation, {
    name: 'publish',
    options: [
      {
        flags: '--review <file>',
        field: 'review',
        read: 'json-file',
        description: 'a JSON file with targets, facts (title, text, topic) and answering',
      },
    ],
  });
}

/** The checked list behind the Knowledge screen (PANT-3520): a site read into facts, and one approval for the kept ones. */
function registerSiteAndFacts(knowledge: Command): void {
  const site = knowledge.command('site').description("Read a company's website into the checked list of facts.");
  registerOperationCommand(site, knowledgeSiteReadOperation, {
    name: 'read',
    arguments: [slugArg, { name: 'address', field: 'address', description: 'the web address, such as example.com' }],
  });
  registerOperationCommand(site, knowledgeSiteStopOperation, { name: 'stop', arguments: [slugArg] });

  const facts = knowledge.command('facts').description('Check the facts that were found, and share the kept ones.');
  const factArg = { name: 'id', field: 'id', description: 'the number, from cardea knowledge facts list' } as const;
  const title = {
    flags: '--title <title>',
    field: 'title',
    description: 'the title (at most 120 characters)',
  } as const;
  const body = { flags: '--body <body>', field: 'body', description: 'the text (at most 600 characters)' } as const;
  const group = {
    flags: '--group <group>',
    field: 'group',
    description: 'company, services, prices, questions, contact, people or policies',
  } as const;
  registerOperationCommand(facts, knowledgeFactsListOperation, {
    name: 'list',
    arguments: [slugArg],
    envelopeJson: true,
  });
  registerOperationCommand(facts, knowledgeFactsTextOperation, {
    name: 'text',
    arguments: [slugArg],
    options: [
      {
        flags: '--from <file>',
        field: 'from',
        read: 'url-or-file',
        description: 'a text, Markdown or HTML file about the company',
      },
    ],
  });
  registerOperationCommand(facts, knowledgeFactsTalkOperation, {
    name: 'talk',
    arguments: [slugArg, { name: 'interview', field: 'interview', description: 'its name, such as gaps-ph-1' }],
  });
  registerOperationCommand(facts, knowledgeFactsAddOperation, {
    name: 'add',
    arguments: [slugArg],
    options: [
      title,
      body,
      group,
      {
        flags: '--use <use>',
        field: 'use',
        description: 'say (callers may hear it), never_say or put_through (rules for the receptionists)',
      },
    ],
  });
  registerOperationCommand(facts, knowledgeFactsEditOperation, {
    name: 'edit',
    arguments: [slugArg, factArg],
    options: [title, body, group],
  });
  registerOperationCommand(facts, knowledgeFactsDecideOperation, {
    name: 'choose',
    arguments: [slugArg],
    options: [
      { flags: '--keep <ids>', field: 'keep', description: 'keep these facts, by number: 2,5' },
      { flags: '--drop <ids>', field: 'drop', description: 'drop these facts' },
      { flags: '--undo <ids>', field: 'undo', description: 'make these open again' },
    ],
  });
  registerOperationCommand(facts, knowledgeLookDecideOperation, {
    name: 'look',
    arguments: [slugArg],
    options: [
      { flags: '--keep <ids>', field: 'keep', description: 'keep this name, logo, colour or link, by number: 1,2' },
      { flags: '--drop <ids>', field: 'drop', description: 'drop these' },
    ],
  });
  registerOperationCommand(facts, knowledgeFactsShareOperation, {
    name: 'share',
    arguments: [slugArg, { name: 'list', field: 'list', description: 'the list, from cardea knowledge facts list' }],
    options: [
      { flags: '--others <slugs>', field: 'others', description: 'other receptionists that may use them: desk,sales' },
      { flags: '--answering', field: 'answering', description: 'also switch on answering for each of them' },
    ],
  });
}
