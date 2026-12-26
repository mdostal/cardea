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
import { publishOperation, scanOperation } from '../../operations/ops/knowledge-site.js';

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
  registerOperationCommand(knowledge, scanOperation, {
    name: 'scan',
    options: [
      {
        flags: '--from <address-or-file>',
        field: 'from',
        read: 'url-or-file',
        description: 'HTTPS address or text file',
      },
      { flags: '--linked', field: 'linked', description: 'skip sitemap on subsequent pages' },
    ],
  });
  registerOperationCommand(knowledge, publishOperation, {
    name: 'publish',
    options: [
      {
        flags: '--review <file>',
        field: 'review',
        read: 'json-file',
        description: 'JSON with targets, facts and answering',
      },
    ],
  });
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
}
