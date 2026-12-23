// The setup interviews of a receptionist (S16-09, D105): what somebody said they want, as a draft. Everything in it came out
// of a conversation, so it needs `read_sensitive` and is returned as marked untrusted data. Nothing here
// applies a draft; starting an interview is `cardea talk --intake` or `meetings.join` with `intake`, and
// `intake.ways` says which ways in work here (S16-11).
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { BROWSER_VOICE_RUNTIME, INTAKE_WAYS, waysIn } from '../../intake/channels.js';
import { draftFile, draftsOf, openQuestionsOf } from '../../intake/draft.js';
import { INTAKE_NAME, INTAKE_NAME_RULE, type Interview } from '../../intake/store.js';
import { LOCAL_VOICE_RULE } from '../../wizard/steps/reach.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';

export const intakeNameField = z.string().regex(INTAKE_NAME, INTAKE_NAME_RULE);
/** The person's own words, or a value written from them. */
const theirs = () => untrusted(z.string(), { source: 'party' });

function interviews(ctx: OperationContext, slug: string) {
  const { intakes } = ctx.services;
  if (intakes === undefined) throw new RefusedOperationError('Setup interviews are not available here.');
  return intakes(ctx.home, slug as Parameters<typeof intakes>[1]);
}

async function interviewOf(ctx: OperationContext, slug: string, name: string): Promise<Interview> {
  if (!maySeeSensitive(ctx)) throw new OperationError('Reading a setup interview needs the read_sensitive scope.');
  const found = await (await interviews(ctx, slug)).get(name);
  if (found === undefined) {
    throw new OperationError(`There is no interview of that name for ${slug}; run cardea intake list ${slug}.`);
  }
  return found;
}

const head = {
  name: z.string(),
  state: z.enum(['open', 'finished']),
  started_at: z.string(),
  updated_at: z.string(),
  /** How many calls it took so far. */
  sessions: z.number().int(),
  receptionists: z.number().int(),
};
const headOf = (one: Interview) => ({
  name: one.name,
  state: one.state,
  started_at: one.createdAt,
  updated_at: one.updatedAt,
  sessions: one.sessions,
  receptionists: draftsOf(one.checklist).length,
});

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({ interviews: z.array(z.strictObject(head)) });

export const intakeListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'intake.list',
  description: 'List the setup interviews a receptionist held, newest first.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    return { interviews: (await (await interviews(ctx, slug)).list()).map(headOf) };
  },
};

const waysOutput = z.strictObject({
  ways: z.array(z.strictObject({ way: z.enum(INTAKE_WAYS), label: z.string(), works: z.boolean(), how: z.string() })),
});

export const intakeWaysOperation: Operation<typeof listInput, typeof waysOutput> = {
  name: 'intake.ways',
  description:
    'The ways a setup interview can be held here (talk now, call me, book a time, type instead): whether each works, and how to start it or what it needs.',
  input: listInput,
  output: waysOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const shown = await ctx.services.showSettings(ctx.home, slug);
    if (!shown.ok) throw new OperationError(shown.reason);
    const facts: Record<string, string | null> = Object.fromEntries(
      shown.adapters.map(({ capability, adapter }) => [capability, adapter]),
    );
    // Browser voice chosen beside a phone runtime is held in its own rule block, written only when chosen.
    if (shown.settings.some((row) => row.setting === `response_rules.${LOCAL_VOICE_RULE}`)) {
      facts.browser_voice = BROWSER_VOICE_RUNTIME;
    }
    return { ways: waysIn(slug, facts) };
  },
};

const answer = z.strictObject({
  item: z.string(),
  state: z.enum(['known', 'assumed']),
  value: theirs(),
  quote: theirs().nullable(),
});
const oneInput = z.strictObject({ slug: slugField, name: intakeNameField });
const showOutput = z.strictObject({
  interview: z.strictObject(head),
  answers: z.array(answer),
  drafts: z.array(
    z.strictObject({
      id: z.string(),
      label: theirs(),
      confirmed: z.boolean(),
      answers: z.array(answer),
      open_questions: z.array(z.string()),
    }),
  ),
  /** Sentences that fit none of the questions. */
  also_said: z.array(theirs()),
  open_questions: z.array(z.string()),
});

const answersOf = (items: Partial<Record<string, { state: 'known' | 'assumed'; value: string; quote?: string }>>) =>
  Object.entries(items).flatMap(([item, held]) =>
    held === undefined ? [] : [{ item, state: held.state, value: held.value, quote: held.quote ?? null }],
  );

export const intakeShowOperation: Operation<typeof oneInput, typeof showOutput> = {
  name: 'intake.show',
  description:
    'Show what a setup interview learned: each answer with the words it came from or marked as assumed, the receptionists it drafts and what is still open.',
  input: oneInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, name }) {
    const one = await interviewOf(ctx, slug, name);
    const held = one.checklist;
    return {
      interview: headOf(one),
      answers: answersOf(held.company),
      drafts: draftsOf(held).map((draft) => ({
        id: draft.id,
        label: draft.label,
        confirmed: draft.confirmed,
        answers: answersOf(held.receptionists.find(({ id }) => id === draft.id)?.items ?? {}),
        open_questions: draft.open,
      })),
      also_said: held.unfiled,
      open_questions: openQuestionsOf(held),
    };
  },
};

const draftInput = z.strictObject({
  slug: slugField,
  name: intakeNameField,
  receptionist: z.string().regex(/^r[0-9]{1,2}$/, 'receptionist is an id from intake.show, such as r1'),
  /** A new file to write the draft to; only from the command line. */
  to: z.string().min(1).max(4096).optional(),
});
const draftOutput = z.strictObject({
  receptionist: z.string(),
  confirmed: z.boolean(),
  file: z.string().nullable(),
  /** The setup file, as YAML. */
  draft: theirs(),
});

export const intakeDraftOperation: Operation<typeof draftInput, typeof draftOutput> = {
  name: 'intake.draft',
  description: 'Give the draft setup file of one receptionist from a setup interview. It is not applied.',
  input: draftInput,
  output: draftOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, name, receptionist, to }) {
    if (to !== undefined && ctx.via !== 'cli') {
      throw new RefusedOperationError('A file is written only from the command line; read the draft here instead.');
    }
    const { checklist } = await interviewOf(ctx, slug, name);
    const rows = await ctx.services.listReceptionists(ctx.home);
    const draft = draftsOf(
      checklist,
      rows.map((row) => row.slug),
    ).find(({ id }) => id === receptionist);
    if (draft === undefined) {
      throw new OperationError(`There is no receptionist ${receptionist} in that interview; run cardea intake show.`);
    }
    const text = draftFile(checklist, draft);
    const file = to === undefined ? null : resolve(to);
    if (file !== null) {
      await writeFile(file, text, { mode: 0o600, flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        throw new OperationError(
          error.code === 'EEXIST'
            ? 'That file is already there; name a new one.'
            : `The file could not be written: ${error.code}.`,
        );
      });
    }
    return { receptionist, confirmed: draft.confirmed, file, draft: text };
  },
};

const removeOutput = z.strictObject({ name: z.string(), removed: z.boolean() });

export const intakeRemoveOperation: Operation<typeof oneInput, typeof removeOutput> = {
  name: 'intake.remove',
  description: 'Delete a setup interview and its drafts. The call records of its conversations stay.',
  input: oneInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, name }) => `Delete the setup interview ${name} of ${slug} and its drafts`,
    scriptable: true,
  },
  async handler(ctx, { slug, name }) {
    return { name, removed: await (await interviews(ctx, slug)).remove(name) };
  },
};
