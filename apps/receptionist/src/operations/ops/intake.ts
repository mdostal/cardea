// The setup interviews of a receptionist (S16-09, D105): what somebody said they want, as a draft. Everything in it came out
// of a conversation, so it needs `read_sensitive` and is returned as marked untrusted data. Only `intake.apply`
// (S16-10) turns drafts into receptionists, after a person confirms the whole batch at the terminal (D41);
// starting an interview is `cardea talk --intake` or `meetings.join` with `intake`, and
// `intake.ways` says which ways in work here (S16-11).
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { ASSISTANT_CAPS } from '../../assistants/model.js';
import { untrusted } from '../../control/untrusted.js';
import {
  AUDIENCES,
  BOOKING_MODES,
  CONNECTIONS,
  type Connection,
  connectionTitle,
  creationAnswersOf,
  IntakeEditError,
  type IntakePlan,
  nextOf,
  type PlannedReceptionist,
  planIntake,
  planText,
  settingsOf,
} from '../../intake/apply.js';
import { BROWSER_VOICE_RUNTIME, INTAKE_WAYS, waysIn } from '../../intake/channels.js';
import { COMPANY, VALUE_MAX } from '../../intake/checklist.js';
import { draftFile, draftsOf, NEEDS_A_PERSON, openQuestionsOf } from '../../intake/draft.js';
import { rememberFollowUp } from '../../intake/follow-up.js';
import { ITEM_IDS } from '../../intake/items.js';
import type { Interview } from '../../intake/store.js';
import { ENTRY_BODY_MAX, ENTRY_TITLE_MAX } from '../../knowledge/service.js';
import { PERSONA_CAPS } from '../../settings/persona.js';
import { MEETING_OPENING_LINE_MAX } from '../../settings/schema.js';
import { SETUP_HELPER_SLUG } from '../../setup-chat/helper.js';
import { modelAnswers } from '../../setup-chat/model.js';
import type { Slug } from '../../store/slug.js';
import { LOCAL_VOICE_RULE } from '../../wizard/steps/reach.js';
import { SOUNDS } from '../../wizard/steps/sound.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { type ApprovalCheck, maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { blurbField, brandField, slugField } from './fields.js';
import { intakeNameField } from './intake-name.js';
import { afterApplyOutput, testCallsAfterApply } from './intake-test-calls.js';
import { withKnowledge } from './knowledge-access.js';
import { listed, nameInText } from './plain-words.js';
import { setupRequest } from './setup.js';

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

const noteInput = z.strictObject({
  slug: slugField,
  name: intakeNameField,
  item: z.enum(ITEM_IDS),
  /** A receptionist of the interview by its id, for its job, its calls or who it is for; the company when left out. */
  about: z
    .string()
    .regex(/^r[0-9]{1,2}$/, 'about is an id from intake.show, such as r1')
    .optional(),
  value: z.string().trim().min(1).max(VALUE_MAX),
});
const noteOutput = z.strictObject({ item: z.string(), about: z.string().nullable(), written: z.boolean() });

export const intakeNoteOperation: Operation<typeof noteInput, typeof noteOutput> = {
  name: 'intake.note',
  description:
    'Type over one note of a setup interview, also while the talk goes on: it takes the new words from the next turn, and a name spelled right here is put right in every note. Nothing is created or switched on.',
  input: noteInput,
  output: noteOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, name, item, about, value }) {
    const intakes = await interviews(ctx, slug);
    if (!(await intakes.type(name, { item, about: about ?? COMPANY, value }))) {
      throw new OperationError(
        `That interview has no such note; run cardea intake show ${slug} ${name} for the ones it has.`,
      );
    }
    return { item, about: about ?? null, written: true };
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

// The review and the apply (S16-10, D105): one card per receptionist, assumed answers marked, a person's edits
// laid over it, then one confirmation at the terminal for the whole batch (D41). An API or MCP call only
// creates a pending approval; the cards are shown again when the person approves it.

const editField = z.strictObject({
  id: z.string().regex(/^r[0-9]{1,2}$/, 'id is a receptionist id from intake.review, such as r1'),
  skip: z.boolean().optional(),
  slug: slugField.optional(),
  brand: brandField.optional(),
  blurb: blurbField.optional(),
  sound: z.enum(SOUNDS).optional(),
  booking: z.enum(BOOKING_MODES).optional(),
  levels: z
    .array(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/))
    .min(1)
    .max(16)
    .optional(),
  audience: z.enum(AUDIENCES).optional(),
  answering: z.boolean().optional(),
  recording: z.boolean().optional(),
  assistant: z.string().trim().max(ASSISTANT_CAPS.name).optional(),
  opening: z.string().trim().max(MEETING_OPENING_LINE_MAX).optional(),
  facts: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(ENTRY_TITLE_MAX),
        body: z.string().trim().min(1).max(ENTRY_BODY_MAX),
      }),
    )
    .max(8)
    .optional(),
  playbook: z.string().trim().max(PERSONA_CAPS.playbook).optional(),
});
const planInput = z.strictObject({
  slug: slugField,
  name: intakeNameField,
  /** What a person changed on the cards; read from a JSON file on the command line. */
  edits: z.array(editField).max(16).optional(),
});
type PlanInput = z.infer<typeof planInput>;

const connectionOutput = {
  connection: z.enum(CONNECTIONS),
  title: z.string(),
  why: z.string(),
  connected: z.boolean(),
};

/** What every receptionist of the install has connected: a capability one of them already uses is kept (D105). */
async function connectedOf(ctx: OperationContext, slugs: readonly string[]): Promise<Set<Connection>> {
  const connected = new Set<Connection>();
  for (const slug of slugs) {
    const shown = await ctx.services.showSettings(ctx.home, slug as Slug);
    if (!shown.ok) continue;
    const has = (capability: string) =>
      shown.adapters.some((row) => row.capability === capability && row.adapter !== null);
    const joiners = shown.settings.find(({ setting }) => setting === 'meetings.joiners')?.value;
    if (has('calendar')) connected.add('calendar');
    if (has('numbers') || (joiners !== undefined && joiners !== 'none')) connected.add('reach');
    if (has('email')) connected.add('mail');
  }
  return connected;
}

async function planOf(ctx: OperationContext, { slug, name, edits }: PlanInput) {
  const interview = await interviewOf(ctx, slug, name);
  const taken = (await ctx.services.listReceptionists(ctx.home)).map((row) => row.slug);
  try {
    return { interview, plan: planIntake(interview.checklist, taken, edits, await connectedOf(ctx, taken)) };
  } catch (error) {
    if (error instanceof IntakeEditError) throw new OperationError(error.message);
    throw error;
  }
}

const connectionsOf = (plan: IntakePlan) =>
  plan.connections.map(({ connection, why, connected }) => ({
    connection,
    title: connectionTitle(connection),
    why,
    connected,
  }));

const reviewOutput = z.strictObject({
  interview: z.strictObject(head),
  receptionists: z.array(
    z.strictObject({
      id: z.string(),
      label: theirs(),
      slug: z.string(),
      brand: theirs(),
      blurb: theirs(),
      type: z.string(),
      sound: z.string().nullable(),
      booking: z.enum(BOOKING_MODES),
      levels: z.array(z.string()),
      audience: z.enum(AUDIENCES).nullable(),
      answering: z.boolean(),
      recording: z.boolean(),
      memory: z.string(),
      /** The name it goes by. */
      assistant: theirs().nullable(),
      /** What it says first on a call; null for the usual line. */
      opening: theirs().nullable(),
      /** What callers may hear, word for word, once a person approves the batch. */
      facts: z.array(z.strictObject({ title: theirs(), body: theirs() })),
      /** How it runs a conversation; only its model reads it. */
      playbook: theirs(),
      confirmed: z.boolean(),
      answers: z.array(answer),
      edited: z.array(z.string()),
      open_questions: z.array(z.string()),
    }),
  ),
  skipped: z.array(z.string()),
  /** What the wizard asks next, in order; only what the drafts need. */
  connections: z.array(z.strictObject(connectionOutput)),
  open_questions: z.array(z.string()),
  needs_a_person: z.array(z.string()),
});

export const intakeReviewOperation: Operation<typeof planInput, typeof reviewOutput> = {
  name: 'intake.review',
  description:
    'Review the receptionists a setup interview drafts, one card each with assumed answers marked and your edits applied, and the connections they need. Nothing is created.',
  input: planInput,
  output: reviewOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    const { interview, plan } = await planOf(ctx, input);
    return {
      interview: headOf(interview),
      receptionists: plan.receptionists.map((one) => ({
        id: one.id,
        label: one.label,
        slug: one.slug,
        brand: one.brand,
        blurb: one.blurb,
        type: one.type,
        sound: one.sound ?? null,
        booking: one.booking,
        levels: one.levels,
        audience: one.audience ?? null,
        answering: one.answering,
        recording: one.recording,
        memory: one.memory,
        assistant: one.assistant ?? null,
        opening: one.opening ?? null,
        facts: one.facts.map(({ title, body }) => ({ title, body })),
        playbook: one.playbook,
        confirmed: one.confirmed,
        answers: one.items.map(({ item, state, value, quote }) => ({ item, state, value, quote: quote ?? null })),
        edited: one.edited,
        open_questions: one.open,
      })),
      skipped: plan.skipped,
      connections: connectionsOf(plan),
      open_questions: plan.open,
      needs_a_person: [...NEEDS_A_PERSON],
    };
  },
};

const applyOutput = z.strictObject({
  created: z.array(z.strictObject({ id: z.string(), slug: z.string() })),
  skipped: z.array(z.string()),
  /** The connections to make now, in order; `next` is null for one the install already has. */
  connections: z.array(z.strictObject({ ...connectionOutput, next: z.string().nullable() })),
  /** Each new receptionist rehearsed with simulated callers, with its own real test call offer (S16-12). */
  test_calls: z.array(afterApplyOutput),
  next: z.string(),
});

/**
 * Who is made: `Create Robin for Sample Bikes`. The setup talk is the operator's own, so the names in it are the
 * operator's. Any other interview was held with somebody else: its names stay out, and the terminal shows them quoted.
 */
async function applySummary(input: PlanInput, check?: ApprovalCheck): Promise<string> {
  const plain = `Create the receptionists drafted in the interview ${input.name}`;
  if (check === undefined) return plain;
  let made: PlannedReceptionist[];
  try {
    const { intakes } = check.services;
    const interview = await (await intakes?.(check.home, input.slug))?.get(input.name);
    if (interview === undefined) return plain;
    const taken = (await check.services.listReceptionists(check.home)).map((row) => row.slug);
    made = planIntake(interview.checklist, taken, input.edits).receptionists;
  } catch {
    // Applying it says what is wrong.
    return plain;
  }
  if (input.slug !== SETUP_HELPER_SLUG)
    return `Create ${made.length} receptionist${made.length === 1 ? '' : 's'} drafted in the interview ${input.name}`;
  const each = made.map(({ assistant, brand }) =>
    assistant === undefined
      ? `a receptionist for ${nameInText(brand)}`
      : `${nameInText(assistant)} for ${nameInText(brand)}`,
  );
  return `Create ${listed(each)}`;
}

export const intakeApplyOperation: Operation<typeof planInput, typeof applyOutput> = {
  name: 'intake.apply',
  description:
    'Create every receptionist a setup interview drafts, with your edits, after one confirmation at the terminal. Over the API or MCP it waits for that approval.',
  input: planInput,
  output: applyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  approvalSummary: applySummary,
  confirm: {
    required: () => true,
    describe: ({ slug, name }) => `Create the receptionists drafted in the interview ${name} with ${slug}`,
    preview: async (ctx, input) => planText((await planOf(ctx, input)).plan),
    scriptable: false,
  },
  async handler(ctx, input) {
    if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt') {
      throw new RefusedOperationError('Creating receptionists from an interview needs a person at the terminal.');
    }
    const { plan, interview: original } = await planOf(ctx, input);
    const created: { id: string; slug: string }[] = [];
    const stop = (one: { slug: string }, reason: string): never => {
      const made = created.map(({ slug }) => slug).join(', ') || 'none';
      throw new OperationError(`${one.slug} stopped: ${reason} Created so far: ${made}.`);
    };
    // The model the install was given on the start page or with `cardea setup model`; without one, setup's own choice.
    const chats = ctx.services.setupChat;
    const model = await chats?.choice(ctx.home);
    const brain = chats === undefined || model === undefined ? {} : modelAnswers(chats.registry, model);
    for (const one of plan.receptionists) {
      const made = await ctx.services.createReceptionist(
        ctx.home,
        // The install keeps that model's key already: nothing is asked for it here.
        {
          ...setupRequest(ctx, { ...creationAnswersOf(one), ...brain }),
          ...(model === undefined ? {} : { keysLater: true }),
        },
      );
      if (!made.ok) stop(one, made.reason);
      created.push({ id: one.id, slug: one.slug });
      for (const { key, value } of settingsOf(one)) {
        const set = await ctx.services.setSetting(
          ctx.home,
          { slug: one.slug as Slug, key, value },
          { actor: ctx.actor, via: ctx.via, confirmedVia: ctx.confirmedVia },
        );
        if (!set.ok) stop(one, `${key}: ${set.reason}`);
      }
      if (one.facts.length > 0) {
        await withKnowledge(ctx, one.slug as Slug, async (knowledge) => {
          for (const { title, body } of one.facts)
            await knowledge.addEntry({ kind: 'info', title, body, public: true });
        });
        // It answers from these once a person lets it answer callers; that switch is on its own card.
        const rules = await ctx.services.setAnswerRules(
          ctx.home,
          { slug: one.slug as Slug, change: {} },
          { actor: ctx.actor, via: ctx.via, confirmedVia: ctx.confirmedVia, typedConfirmation: true },
        );
        if (!rules.ok) stop(one, rules.reason);
      }
    }
    for (const one of created)
      rememberFollowUp(ctx.home, one.slug as Slug, {
        host: input.slug,
        name: input.name,
        interviewStarted: original.createdAt,
      });
    const first = created[0]?.slug ?? input.slug;
    const connections = connectionsOf(plan).map((one) => ({
      ...one,
      next: one.connected ? null : nextOf(one.connection, first),
    }));
    const test_calls = await testCallsAfterApply(
      ctx,
      created.map(({ slug }) => slug as Slug),
    );
    return {
      created,
      skipped: plan.skipped,
      connections,
      test_calls,
      next: connections.find(({ next }) => next !== null)?.next ?? 'cardea receptionist list',
    };
  },
};
