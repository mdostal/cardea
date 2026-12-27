// Public entries drafted from a company's own page or file (PANT-3284). `knowledge.draft` reads it and
// keeps a private list; `knowledge.drafts` shows the list with the line each entry came from;
// `knowledge.approve` makes the list public, after a person read it word for word at the terminal (D41).
// The text comes from outside, so it is marked data (source `party`) until a person approved it.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { DRAFT_TOPICS, draftOf, proposeEntries } from '../../knowledge/draft.js';
import { fetchPage, type PageFormat, pageName } from '../../knowledge/page.js';
import { PAGE_MAX_CHARS, plainLine } from '../../knowledge/page-lines.js';
import { hearableText, type WaitingDraft } from '../../knowledge/service.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
import type { ApprovalCheck, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { requireTerminalApproval, withKnowledge } from './knowledge-access.js';
import {
  answeringText,
  factReader,
  grantPublicFacts,
  isOn,
  readerChanges,
  switchOnAnswering,
} from './knowledge-answering.js';
import { byName, receptionistNames } from './plain-words.js';

const outside = () => untrusted(z.string(), { source: 'party' });

const draftFields = {
  receptionist: z.string(),
  /** Names exactly this list; null when none waits. */
  draft: z.string().nullable(),
  source: outside().nullable(),
  created_at: z.string().nullable(),
  /** Lines that talk to an assistant instead of about the company: they are not in the list. */
  left_out: z.number(),
  entries: z.array(
    z.strictObject({
      number: z.number(),
      about: z.enum(DRAFT_TOPICS),
      kind: z.enum(['faq', 'offer', 'info']),
      title: outside(),
      body: outside(),
      line: z.number(),
      source_line: outside(),
      similar_entry: z.string().nullable(),
      already_public: z.boolean(),
    }),
  ),
  next: z.string(),
};
const draftOutput = z.strictObject(draftFields);

const shown = (slug: string, draft: WaitingDraft | undefined): z.infer<typeof draftOutput> => ({
  receptionist: slug,
  draft: draft?.id ?? null,
  source: draft?.source ?? null,
  created_at: draft?.created_at ?? null,
  left_out: draft?.left_out ?? 0,
  entries: (draft?.entries ?? []).map((entry) => ({
    number: entry.number,
    about: entry.topic,
    kind: entry.kind,
    title: entry.title,
    body: entry.body,
    line: entry.line,
    source_line: entry.quote,
    similar_entry: entry.similar,
    already_public: entry.known,
  })),
  next:
    draft === undefined
      ? `cardea knowledge draft ${slug} --from <url or file>`
      : `cardea knowledge approve ${slug} ${draft.id}`,
});

const draftInput = z.strictObject({
  slug: slugField,
  from: z.union(
    [
      z.string().min(1).max(2000),
      z.strictObject({
        name: z
          .string()
          .min(1)
          .max(200)
          .regex(/^[^/\\\0]+$/, 'must be a file name, not a path'),
        text: z.string().max(PAGE_MAX_CHARS, `the file is larger than ${PAGE_MAX_CHARS} characters`),
      }),
    ],
    { error: () => 'pass the https address of a page, or a file as its name and its text' },
  ),
});

export const formatOf = (name: string, text: string): PageFormat =>
  /\.x?html?$/i.test(name) || /^\s*<(!doctype html|html)\b/i.test(text.slice(0, 500)) ? 'html' : 'text';

/** Reads a page or a file and proposes public entries; nothing becomes public. */
export const knowledgeDraftOperation: Operation<typeof draftInput, typeof draftOutput> = {
  name: 'knowledge.draft',
  description:
    'Draft public entries from a company page (https) or file: what it does, offers, who it helps, how work starts, prices only if written, common questions, each with its source line. The list stays private until a person approves it at the terminal; a new draft takes the place of the one before.',
  input: draftInput,
  output: draftOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, from }) {
    // Opened first: a receptionist that is not there is refused before anything is fetched.
    return withKnowledge(ctx, slug, async (knowledge) => {
      let read: { text: string; format: PageFormat };
      let source: string;
      if (typeof from === 'string') {
        const page = await (ctx.services.fetchPage ?? fetchPage)(from);
        if (!page.ok) throw new RefusedOperationError(`${page.reason} Nothing was changed.`);
        read = page;
        source = pageName(from);
      } else {
        read = { text: from.text, format: formatOf(from.name, from.text) };
        source = plainLine(from.name) || 'file';
      }
      const proposed = proposeEntries(read.text, read.format);
      if (proposed.entries.length === 0) {
        throw new RefusedOperationError(
          'Nothing on it says what the company does, offers or answers. A page that builds itself in the browser has no text to read: pass a file with the text instead. Nothing was changed.',
        );
      }
      return shown(slug, await knowledge.saveDraft(draftOf(proposed, source, new Date().toISOString())));
    });
  },
};

const draftsInput = z.strictObject({ slug: slugField });

/** The list that waits for approval. */
export const knowledgeDraftsOperation: Operation<typeof draftsInput, typeof draftOutput> = {
  name: 'knowledge.drafts',
  description: 'Show the drafted entries that wait for approval, each with the line of the page it came from.',
  input: draftsInput,
  output: draftOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, { slug }) => withKnowledge(ctx, slug, async (knowledge) => shown(slug, await knowledge.readDraft())),
};

const numbersField = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .filter((part) => part.trim() !== '')
          .map(Number)
      : value,
  z
    .array(
      z
        .number({ error: () => 'pass entry numbers, separated by commas' })
        .int()
        .min(1)
        .max(100),
    )
    .max(100),
);

const approveInput = z.strictObject({
  slug: slugField,
  draft: z.string().regex(/^[a-f0-9]{16}$/, 'pass the id that knowledge drafts shows'),
  except: numbersField.default([]),
  answering: z.boolean().default(false),
});
const approveOutput = z.strictObject({
  receptionist: z.string(),
  published: z.array(z.string()),
  /** Entries that were public already, word for word. */
  unchanged: z.array(z.number()),
  /** True when the receptionist now answers questions from its public entries. */
  answering: z.boolean(),
  next: z.string(),
});

const REPLACED = 'That list is not waiting any more: it was approved, or a newer draft took its place.';

/** What approving the list does, word for word. */
async function approvalLines(ctx: ApprovalCheck, { slug, draft: id, except, answering }: z.infer<typeof approveInput>) {
  const reader = await factReader(ctx, slug);
  const lines = await withKnowledge(ctx, slug, async (knowledge) => {
    const draft = await knowledge.readDraft();
    if (draft?.id !== id) {
      throw new RefusedOperationError(`${REPLACED} Run cardea knowledge drafts ${slug}. Nothing was changed.`);
    }
    const entries = draft.entries.filter((entry) => !except.includes(entry.number) && !entry.known);
    return [
      `From ${draft.source}. A caller could hear, word for word:`,
      ...entries.map((entry) => `--- ${entry.number} (line ${entry.line}: "${entry.quote}")\n${hearableText(entry)}`),
    ];
  });
  return [
    ...lines,
    ...(reader === undefined ? [] : readerChanges(reader, answering, (await receptionistNames(ctx, [slug]))(slug))),
  ];
}

const approveText = ({ slug, except, answering }: z.infer<typeof approveInput>): string =>
  [
    `Let callers of ${slug} hear the drafted facts${except.length > 0 ? `, without ${except.length === 1 ? 'number' : 'numbers'} ${except.join(', ')}` : ''}.`,
    ...(answering ? [answeringText(slug)] : []),
  ].join(' ');

/** Makes the drafted list public, once, after a person read it. */
export const knowledgeApproveOperation: Operation<typeof approveInput, typeof approveOutput> = {
  name: 'knowledge.approve',
  description:
    'Make a drafted list public after a person read it word for word at the terminal; except leaves entries out by number, answering also switches on answering. Over the API and MCP it creates a pending approval.',
  input: approveInput,
  output: approveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  approvalRequiredWhen: () => true,
  approvalRequiredWhenLabel: 'always: it makes entries public',
  approvalDetails: (input, check) => approvalLines(check, input),
  outdated: (check, { slug, draft }) =>
    withKnowledge(check, slug, async (knowledge) =>
      (await knowledge.readDraft())?.id === draft ? undefined : `Outdated: ${REPLACED}`,
    ),
  scopes: ['write'],
  mutates: true,
  approvalSummary: byName(approveText),
  confirm: {
    required: () => true,
    describe: approveText,
    preview: async (ctx, input) => (await approvalLines(ctx, input)).join('\n'),
    scriptable: false,
  },
  async handler(ctx, { slug, draft, except, answering }) {
    requireTerminalApproval(ctx, 'Making an entry public');
    const reader = await factReader(ctx, slug);
    // One that must not answer is refused before anything is public.
    if (answering && reader?.canAnswer === false && reader.whyNot !== undefined)
      throw new RefusedOperationError(reader.whyNot);
    if (ctx.approvalId !== undefined) {
      const waiting = await withKnowledge(ctx, slug, (knowledge) => knowledge.readDraft());
      if (waiting?.id !== draft) throw new RejectedApprovalError('stale', `${REPLACED} Nothing was changed.`);
    }
    const { added, skipped } = await withKnowledge(ctx, slug, (knowledge) => knowledge.approveDraft(draft, except));
    if (reader !== undefined && reader.whyNot === undefined) await grantPublicFacts(ctx, reader);
    const on = answering ? await switchOnAnswering(ctx, slug) : await isOn(ctx, slug);
    return {
      receptionist: slug,
      published: added.map((entry) => entry.id),
      unchanged: skipped,
      answering: on,
      next: on ? `cardea knowledge public ${slug}` : `cardea settings rules show ${slug}`,
    };
  },
};

export const KNOWLEDGE_DRAFT_OPERATIONS = [
  knowledgeDraftOperation,
  knowledgeDraftsOperation,
  knowledgeApproveOperation,
] as const;
