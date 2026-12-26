// Operator knowledge as operations (M5-K, plan sections 4.5, 4.12, 4.13): offers, FAQs, info and
// policies, with the `experience` and `network` statement tags. Entries are private unless public;
// making one public is approval-required and the approval shows the exact text a caller could hear.
// Making one private, removing one and pruning an import are confirmed. Entries always live in the
// receptionist's own built-in store. Entry text is returned as marked data (source `operator`).

import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { levelId } from '../../knowledge/catalogue.js';
import {
  ENTRY_KINDS,
  entryBodySchema,
  entryIdSchema,
  entryTitleSchema,
  hearableText,
  IMPORT_MAX_CHARS,
  type ImportEntry,
  type KnowledgeAccess,
  type KnowledgeEntry,
  KnowledgeRefusal,
  tagSchema,
  tagsSchema,
  validateImportDocument,
} from '../../knowledge/service.js';
import type { Slug } from '../../store/slug.js';
import { AnswersFileError, parseStrictYaml } from '../../wizard/answers.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { ApprovalCheck, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { answeringText, checkAnswering, switchOnAnswering } from './knowledge-answering.js';

/** Opens the knowledge of `slug`, runs `fn`, closes it; a knowledge refusal becomes a plain refusal. */
export async function withKnowledge<T>(
  ctx: ApprovalCheck,
  slug: Slug,
  fn: (knowledge: KnowledgeAccess) => Promise<T>,
): Promise<T> {
  if (ctx.services.knowledge === undefined) {
    throw new OperationError('Knowledge and contacts are not available in this process; run the cardea command.');
  }
  const knowledge = await ctx.services.knowledge(ctx.home, slug);
  try {
    return await fn(knowledge);
  } catch (error) {
    if (error instanceof KnowledgeRefusal) throw new RefusedOperationError(error.message);
    throw error;
  } finally {
    await knowledge.close();
  }
}

/** Approval-required changes run only once a person approved them at the terminal (D41). */
export function requireTerminalApproval(ctx: OperationContext, what: string): void {
  if (ctx.via === 'cli' && ctx.confirmedVia === 'prompt') return;
  throw new RefusedOperationError(
    `${what} is approval-required: a person approves it at the terminal (cardea approvals, or the cardea command at a terminal). Nothing was changed.`,
  );
}

/** Tags as a list, or one comma-separated string from the CLI. */
const tagsField = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((tag) => tag.trim())
          .filter((tag) => tag.length > 0)
      : value,
  tagsSchema,
);

const entryOutput = () =>
  z.strictObject({
    id: z.string(),
    kind: z.enum(ENTRY_KINDS),
    title: untrusted(z.string(), { source: 'operator' }),
    body: untrusted(z.string(), { source: 'operator' }),
    tags: z.array(z.string()),
    public: z.boolean(),
    level: levelId,
    contact_id: z.string().optional(),
    provenance: z.string(),
    import_file: z.string().nullable(),
    updated_at: z.string(),
  });

const present = (entry: KnowledgeEntry): z.infer<ReturnType<typeof entryOutput>> => ({
  ...entry,
  tags: [...entry.tags],
});

function levelApproval(
  slug: string,
  entries: readonly { level?: string | undefined; kind: string; title: string; body: string }[],
) {
  if (entries.every((e) => !e.level || e.level === 'public')) return approvalText(slug, entries);
  return (
    'Assign knowledge on ' +
    slug +
    '. Receptionists with these levels can read the following entries. Guests may hear sayable entries.\n' +
    entries.map((e) => 'Level ' + (e.level ?? 'public') + '\n' + hearableText(e)).join('\n')
  );
}
const approvalText = (slug: string, entries: ReadonlyArray<{ kind: string; title: string; body: string }>): string =>
  `Make ${entries.length === 1 ? 'this entry' : `these ${entries.length} entries`} public on ${slug}; a caller could hear, word for word:\n${entries
    .map((entry) => `---\n${hearableText(entry)}`)
    .join('\n')}\n---`;

// --- knowledge.add -----------------------------------------------------------------------------

const addInput = z
  .strictObject({
    slug: slugField,
    id: entryIdSchema.optional(),
    kind: z.enum(ENTRY_KINDS),
    title: entryTitleSchema,
    body: entryBodySchema,
    tags: tagsField.optional(),
    public: z.boolean().default(false),
    level: levelId.optional(),
    contact_id: z
      .string()
      .regex(/^ct_[a-f0-9]{24}$/)
      .optional(),
    // Also switch on answering from public entries (PANT-3524): one approval for the entry and the switches.
    answering: z.boolean().default(false),
  })
  .refine((input) => !input.answering || (input.public && input.level === undefined), {
    message: '--answering needs --public and no --level: answering only uses public entries',
    path: ['answering'],
  });
const entryResult = z.strictObject({ entry: entryOutput() });
const addResult = z.strictObject({ entry: entryOutput(), answering: z.boolean().optional() });

export const knowledgeAddOperation: Operation<typeof addInput, typeof addResult> = {
  name: 'knowledge.add',
  description:
    'Add an offer, FAQ, info or policy entry; private unless --public, and --answering also switches on answering. Tag experience and network statements with experience or network.',
  input: addInput,
  output: addResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  approvalRequiredWhen: (input) => input.public === true || input.level !== undefined,
  approvalRequiredWhenLabel: 'public=true or level assigned',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: (input) => input.public === true || input.level !== undefined,
    describe: (input) =>
      [levelApproval(input.slug, [input]), ...(input.answering ? [answeringText(input.slug)] : [])].join('\n'),
    scriptable: false,
  },
  async handler(ctx, input) {
    if (input.public || input.level !== undefined)
      requireTerminalApproval(ctx, input.level ? 'Assigning a knowledge level' : 'Making an entry public');
    // A receptionist that cannot answer is refused before the entry is stored.
    if (input.answering) await checkAnswering(ctx, input.slug);
    const added = await withKnowledge(ctx, input.slug, async (knowledge) => ({
      entry: present(
        await knowledge.addEntry({
          id: input.id,
          kind: input.kind,
          title: input.title,
          body: input.body,
          tags: input.tags,
          public: input.public,
          level: input.level,
          contact_id: input.contact_id,
        }),
      ),
    }));
    return input.answering ? { ...added, answering: await switchOnAnswering(ctx, input.slug) } : added;
  },
};

// --- knowledge.update --------------------------------------------------------------------------

const updateInput = z
  .strictObject({
    slug: slugField,
    id: entryIdSchema,
    kind: z.enum(ENTRY_KINDS).optional(),
    title: entryTitleSchema.optional(),
    body: entryBodySchema.optional(),
    tags: tagsField.optional(),
    public: z.boolean().optional(),
    private: z.boolean().optional(),
  })
  .refine((input) => !(input.public === true && input.private === true), {
    message: 'pass --public or --private, not both',
    path: ['private'],
  })
  .refine(
    (input) =>
      input.public !== true || (input.kind !== undefined && input.title !== undefined && input.body !== undefined),
    {
      // The approval must show, and bind, the exact text a caller could hear.
      message:
        '--public needs --kind, --title and --body: the approval shows the exact text a caller could hear (copy them from knowledge show)',
      path: ['public'],
    },
  );

const madePublic = (input: z.infer<typeof updateInput>): boolean => input.public === true;
const madePrivate = (input: z.infer<typeof updateInput>): boolean => input.private === true || input.public === false;

export const knowledgeUpdateOperation: Operation<typeof updateInput, typeof entryResult> = {
  name: 'knowledge.update',
  description: 'Change an entry; --public is approval-required, --private is confirmed.',
  input: updateInput,
  output: entryResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  approvalRequiredWhen: madePublic,
  approvalRequiredWhenLabel: 'public=true',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: (input) => madePublic(input) || madePrivate(input),
    describe: (input) =>
      madePublic(input)
        ? approvalText(input.slug, [{ kind: input.kind ?? '', title: input.title ?? '', body: input.body ?? '' }])
        : `Make entry ${input.id} private on ${input.slug}; callers stop hearing it.`,
    scriptable: (input) => !madePublic(input),
  },
  async handler(ctx, input) {
    if (madePublic(input)) requireTerminalApproval(ctx, 'Making an entry public');
    return withKnowledge(ctx, input.slug, async (knowledge) => {
      if (madePublic(input)) {
        const current = await knowledge.getEntry(input.id);
        if (current === undefined) throw new KnowledgeRefusal(`There is no entry ${input.id}. Nothing was changed.`);
      }
      const visibility = madePublic(input) ? true : madePrivate(input) ? false : undefined;
      return {
        entry: present(
          await knowledge.updateEntry(input.id, {
            kind: input.kind,
            title: input.title,
            body: input.body,
            tags: input.tags,
            public: visibility,
          }),
        ),
      };
    });
  },
};

// --- knowledge.list / show / search ------------------------------------------------------------

const listInput = z.strictObject({
  slug: slugField,
  kind: z.enum(ENTRY_KINDS).optional(),
  tag: tagSchema.optional(),
  public: z.boolean().optional(),
});
const listOutput = z.strictObject({ entries: z.array(entryOutput()) });

export const knowledgeListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'knowledge.list',
  description: "List a receptionist's knowledge entries, optionally by kind, tag or public.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, kind, tag, public: isPublic }) {
    return withKnowledge(ctx, slug, async (knowledge) => ({
      entries: (
        await knowledge.listEntries({
          ...(kind !== undefined ? { kind } : {}),
          ...(tag !== undefined ? { tag } : {}),
          ...(isPublic !== undefined ? { public: isPublic } : {}),
        })
      ).map(present),
    }));
  },
};

const showInput = z.strictObject({ slug: slugField, id: entryIdSchema });

export const knowledgeShowOperation: Operation<typeof showInput, typeof entryResult> = {
  name: 'knowledge.show',
  description: 'Show one knowledge entry.',
  input: showInput,
  output: entryResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    return withKnowledge(ctx, slug, async (knowledge) => {
      const entry = await knowledge.getEntry(id);
      if (entry === undefined) {
        throw new KnowledgeRefusal(`There is no entry ${id}; run cardea knowledge list ${slug}.`);
      }
      return { entry: present(entry) };
    });
  },
};

const searchInput = z.strictObject({
  slug: slugField,
  query: z.string().trim().min(1).max(200),
  limit: z
    .preprocess(
      (value) => (typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value),
      z.number().int().min(1).max(20),
    )
    .default(10),
});

export const knowledgeSearchOperation: Operation<typeof searchInput, typeof listOutput> = {
  name: 'knowledge.search',
  description: "Search a receptionist's knowledge entries by words in their title or body.",
  input: searchInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, query, limit }) {
    return withKnowledge(ctx, slug, async (knowledge) => ({
      entries: (await knowledge.searchEntries(query, limit)).map(present),
    }));
  },
};

// --- knowledge.remove --------------------------------------------------------------------------

const removeOutput = z.strictObject({ id: z.string(), removed: z.boolean() });

export const knowledgeRemoveOperation: Operation<typeof showInput, typeof removeOutput> = {
  name: 'knowledge.remove',
  description: 'Remove a knowledge entry; confirmed. A public entry stops being heard.',
  input: showInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id }) => `Remove entry ${id} from ${slug}; callers stop hearing it if it was public.`,
    scriptable: true,
  },
  async handler(ctx, { slug, id }) {
    return withKnowledge(ctx, slug, async (knowledge) => {
      const removed = await knowledge.removeEntry(id);
      if (!removed) throw new KnowledgeRefusal(`There is no entry ${id}. Nothing was changed.`);
      return { id, removed };
    });
  },
};

// --- knowledge.import --------------------------------------------------------------------------

const fileField = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^/\\\0]+$/, 'must be a file name, not a path'),
  text: z.string().max(IMPORT_MAX_CHARS, `the file is larger than ${IMPORT_MAX_CHARS} characters`),
});

const importInput = z.strictObject({
  slug: slugField,
  file: fileField,
  level: levelId.optional(),
  dry_run: z.boolean().default(false),
  prune: z.boolean().default(false),
});

const importOutput = z.strictObject({
  file: z.string(),
  dry_run: z.boolean(),
  added: z.array(z.string()),
  updated: z.array(z.string()),
  unchanged: z.array(z.string()),
  removed: z.array(z.string()),
  made_public: z.array(z.string()),
});

/** Parses and validates the whole file; throws a refusal naming the entry and field. */
export function readImportFile(file: { name: string; text: string }): ImportEntry[] {
  let document: unknown;
  try {
    document = parseStrictYaml(file.text, file.name);
  } catch (error) {
    if (error instanceof AnswersFileError) {
      throw new RefusedOperationError(`${error.message} Nothing was imported.`);
    }
    throw error;
  }
  try {
    return validateImportDocument(document, file.name);
  } catch (error) {
    if (error instanceof KnowledgeRefusal) throw new RefusedOperationError(error.message);
    throw error;
  }
}

/** The public entries a file holds, or none when it does not parse (the handler then refuses it). */
function approvalEntries(file: { name: string; text: string }, level?: string): ImportEntry[] {
  try {
    return readImportFile(file)
      .map((e) => ({ ...e, level: e.level ?? level }))
      .filter((entry) => entry.public === true || entry.level !== undefined || level !== undefined);
  } catch {
    return [];
  }
}

export const knowledgeImportOperation: Operation<typeof importInput, typeof importOutput> = {
  name: 'knowledge.import',
  description:
    'Import entries from a YAML file (version: 1, entries: [...]); the whole file is checked first, the import is idempotent by id, --dry-run writes nothing, --prune removes entries an earlier import of the same file name held.',
  input: importInput,
  output: importOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  approvalRequiredWhen: (input) => !input.dry_run && approvalEntries(input.file, input.level).length > 0,
  approvalRequiredWhenLabel: 'public or level assigned, except dry runs',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: (input) => !input.dry_run && (input.prune || approvalEntries(input.file, input.level).length > 0),
    describe: (input) => {
      const pub = approvalEntries(input.file, input.level);
      const prune = input.prune
        ? `Remove the entries an earlier import of ${input.file.name} held that the file no longer has.`
        : '';
      return [pub.length > 0 ? levelApproval(input.slug, pub) : '', prune].filter((part) => part !== '').join('\n');
    },
    scriptable: (input) => approvalEntries(input.file, input.level).length === 0,
  },
  async handler(ctx, { slug, file, dry_run, prune, level }) {
    const entries = readImportFile(file).map((e) => ({ ...e, level: e.level ?? level }));
    if (!dry_run && entries.some((e) => e.level !== undefined))
      requireTerminalApproval(ctx, 'Assigning a knowledge level');
    return withKnowledge(ctx, slug, async (knowledge) => {
      const plan = dry_run ? await knowledge.planImport(file.name, entries, prune) : undefined;
      if (plan !== undefined) return { file: file.name, dry_run: true, ...copy(plan) };
      const preview = await knowledge.planImport(file.name, entries, prune);
      if (preview.made_public.length > 0) requireTerminalApproval(ctx, 'Making an entry public');
      const result = await knowledge.applyImport(file.name, entries, prune);
      return { file: file.name, dry_run: false, ...copy(result) };
    });
  },
};

function copy(plan: {
  added: readonly string[];
  updated: readonly string[];
  unchanged: readonly string[];
  removed: readonly string[];
  made_public: readonly string[];
}) {
  return {
    added: [...plan.added],
    updated: [...plan.updated],
    unchanged: [...plan.unchanged],
    removed: [...plan.removed],
    made_public: [...plan.made_public],
  };
}

export const KNOWLEDGE_OPERATIONS = [
  knowledgeAddOperation,
  knowledgeUpdateOperation,
  knowledgeListOperation,
  knowledgeShowOperation,
  knowledgeSearchOperation,
  knowledgeRemoveOperation,
  knowledgeImportOperation,
] as const;

// `knowledge.public` shows the operator exactly what a caller could hear: it reads through the same
// door as a conversation, so nothing can be sayable and not listed. The text is the operator's own
// (only operator-written entries are public), so the fields are plain.
const publicInput = z.strictObject({ slug: slugField });
const publicOutput = z.strictObject({
  entries: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(['faq', 'offer', 'info']),
      title: z.string(),
      body: z.string(),
      updated_at: z.string(),
    }),
  ),
});

/** Lists everything a receptionist knows that a caller can hear. */
export const knowledgePublicOperation: Operation<typeof publicInput, typeof publicOutput> = {
  name: 'knowledge.public',
  description: 'List exactly what a caller could hear from a receptionist: its public FAQs, offers and information.',
  input: publicInput,
  output: publicOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    if (ctx.services.publicKnowledge === undefined) {
      throw new OperationError('This process cannot read knowledge; run cardea knowledge public at a terminal.');
    }
    const reader = await ctx.services.publicKnowledge(ctx.home, slug);
    return { entries: (await reader.list()).map((entry) => ({ ...entry })) };
  },
};
