// `wizard.next`: the wizard plan as data, for the browser wizard (ui-wizard-settings). It builds the
// same plan the terminal wizard builds (buildWizardPlan) from the answers so far and says which step
// still needs an answer. It never takes a protected value: a value for a `secret` field is refused,
// naming the field and never repeating the value, and the reply only says whether one is held.
import type { Registry } from '@cardea/conversation';
import { z } from 'zod';
import { FLAYR } from '../../adapters/character/flayr.js';
import { ADAPTER_NOTES, STACK_GROUPS, STORAGE_PIECE, stackPiece } from '../../adapters/stack.js';
import { cardeaCommand } from '../../core/launcher.js';
import { parseSlug } from '../../store/slug.js';
import { openSystemStore } from '../../store/system-store.js';
import { guideLines, guideStepId } from '../../wizard/guide.js';
import {
  type AnswerValue,
  adapterChoiceKey,
  adapterFieldKey,
  adapterTitles,
  buildWizardPlan,
  fieldWords,
  type PlanField,
  type PlanStep,
  SECRET_AT_APPROVAL,
  SECRET_PROVIDED,
  stepProblems,
} from '../../wizard/plan.js';
import { readRolesOnFile } from '../../wizard/roles-on-file.js';
import { secretFieldOf, secretFields } from '../../wizard/secret-fields.js';
import {
  APPLY_STEP_ID,
  BRAND_KEY,
  CALENDAR_CAPABILITY,
  CREATE_SECTION_TITLE,
  createSectionLines,
  isOptionalKey,
  NOTES_SECTION_TITLE,
  presetOf,
  REVIEW_STEP_ID,
  reviewSections,
  reviewText,
  TYPE_KEY,
  TYPE_PRESETS,
  VERIFY_STEP_ID,
} from '../../wizard/steps/core.js';
import { normalizeRoleAnswers, type RolesOnFile } from '../../wizard/steps/roles.js';
import { normalizeStackAnswers } from '../../wizard/steps/stack.js';
import { readOnPage } from '../context.js';
import { ForbiddenOperationError, OperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext, type WizardServices } from '../types.js';
import { slugField } from './fields.js';
import { answerAsGiven } from './setup.js';

const answerValue = z.union([z.string().max(2000), z.boolean()]);

const nextInput = z.strictObject({
  /** The receptionist being reconfigured; left out while a new one is set up. */
  slug: slugField.optional(),
  /** Reconfigure only this capability's adapter choice and steps. */
  capability: z.string().min(1).max(64).optional(),
  /** The receptionist type; stands for the `type` answer when the answers leave it out. */
  preset: z.string().min(1).max(64).optional(),
  answers: z.record(z.string().max(200), answerValue),
});

const fieldOutput = z.strictObject({
  name: z.string(),
  label: z.string(),
  /** `multi` is a set of tick boxes: any of `choices`, answered as their ids in one comma-separated text. */
  kind: z.enum(['text', 'secret', 'choice', 'multi', 'boolean', 'number']),
  required: z.boolean(),
  choices: z.array(z.string()).optional(),
  help: z.string().optional(),
  default: z.union([z.string(), z.boolean()]).optional(),
  suggested: z.union([z.string(), z.boolean()]).optional(),
  /** The field of the same step `suggested` is made from: ask again when its answer changes. */
  suggestedFrom: z.string().optional(),
  silent: z.boolean().optional(),
  labels: z.strictObject({ yes: z.string(), no: z.string() }).optional(),
  /** Shown as a checkbox rather than two options (PANT-3161: the integrations checklist). */
  display: z.literal('checkbox').optional(),
  /**
   * How each choice reads, in the order of `choices` (PANT-2740): a plain label, what it is for, and
   * its cost and speed. `value` is the raw id, shown only under the technical names. Planned options
   * (PANT-3021) follow the built ones and are not in `choices`.
   */
  options: z
    .array(
      z.strictObject({
        value: z.string(),
        label: z.string(),
        about: z.string().optional(),
        note: z.string().optional(),
        /** Set on an option that is planned and not built yet: after the built ones, never a choice. */
        planned: z.strictObject({ ticket: z.string() }).optional(),
      }),
    )
    .optional(),
});

/** One piece of the stack on the "How it is built" step (D75). */
const stackRowOutput = z.strictObject({
  group: z.string(),
  capability: z.string(),
  label: z.string(),
  adapter: z.string().nullable(),
  recommended: z.string().nullable(),
  state: z.enum(['recommended', 'chosen', 'skipped']),
  from: z.string().optional(),
  note: z.string().optional(),
  /** The adapter and the recommended one in plain words. */
  adapterLabel: z.string(),
  recommendedLabel: z.string(),
});

/** Where a step stands in its section (PANT-3161): "Phone · step 3 of 9". */
const sectionOutput = z.strictObject({ title: z.string(), step: z.number().int(), of: z.number().int() });

const stepOutput = z.strictObject({
  skipField: z.string().optional(),
  section: sectionOutput.optional(),
  choiceIndex: z.number().int().optional(),
  id: z.string(),
  title: z.string(),
  help: z.string().optional(),
  fields: z.array(fieldOutput),
  stack: z.array(stackRowOutput).optional(),
  /**
   * Set on a step that reads best as one table (PANT-3395): per row, the `multi` field with who may do it and
   * the `choice` field with the usual one. Both are ordinary fields of the step too.
   */
  grid: z
    .strictObject({ rows: z.array(z.strictObject({ label: z.string(), pick: z.string(), usual: z.string() })) })
    .optional(),
});

const nextOutput = z.strictObject({
  next: stepOutput.nullable(),
  /** Every step of the plan in order, so a front end can show where `next` stands. */
  steps: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      skipField: z.string().optional(),
      section: sectionOutput.optional(),
    }),
  ),
  unavailable: z.array(z.string()),
  progress: z.strictObject({ index: z.number().int(), total: z.number().int() }),
  /** Why `next` is not answered yet, per field (`field` null for the step's own check). */
  problems: z.array(z.strictObject({ field: z.string().nullable(), message: z.string() })),
  /**
   * The protected values the plan asks for: whether one is held, and the command that sets it at a
   * terminal. `after_apply` is true while the receptionist does not exist yet: the value is set once
   * it does, so the plan goes on without it. `held_for_approval` marks a new receptionist's calendar
   * link: the browser may send it with the setup, and it is kept secret until approved at the terminal.
   * `optional` marks a model's key that the model may not need, as a local one does not. `at_approval` marks
   * a key a Settings change of a carrier, calendar, joiner or channel still needs: the signed-in person types
   * it in the page while approving the change (PANT-3412), so the plan goes on without it.
   */
  protected_values: z.array(
    z.strictObject({
      field: z.string(),
      present: z.boolean(),
      after_apply: z.boolean(),
      command: z.string(),
      held_for_approval: z.literal(true).optional(),
      optional: z.literal(true).optional(),
      at_approval: z.literal(true).optional(),
    }),
  ),
  /** What apply will create or change, one line per answer; empty until every step is answered. */
  review: z.array(z.string()),
  /** The same review, one card per section with only its decisions (PANT-3165); empty until then too. */
  review_sections: z.array(z.strictObject({ title: z.string(), lines: z.array(z.string()) })),
});

type NextOutput = z.infer<typeof nextOutput>;

function wizardServices(ctx: OperationContext): WizardServices {
  const wizard = ctx.services.wizard;
  if (wizard === undefined) throw new OperationError('The setup wizard is not available in this process.');
  return wizard;
}

/**
 * The guide of the adapter a step belongs to, when its key step is not the step shown and that step's
 * keys wait for the terminal: the browser never shows a key step, so the guide would otherwise be lost.
 * Only a step that itself asks for a key carries it: a page that asks for none (the local voice server's,
 * say) never shows how to get one (PANT-3460).
 */
export function deferredGuide(
  registry: Registry,
  shown: { id: string; fields: readonly { kind: string }[] },
  held: ReadonlyMap<string, { after_apply: boolean }>,
): string[] | undefined {
  const stepId = shown.id;
  if (!shown.fields.some((field) => field.kind === 'secret')) return undefined;
  const adapter = registry.capabilities
    .flatMap((capability) => registry.byCapability(capability))
    .find((candidate) => stepId.startsWith(`${candidate.id}.`));
  const keyStep = adapter === undefined ? undefined : guideStepId(adapter);
  if (adapter === undefined || keyStep === undefined || stepId === adapterFieldKey(adapter.id, keyStep))
    return undefined;
  const keys = adapter.wizardSteps.find((step) => step.id === keyStep)?.fields.filter((f) => f.kind === 'secret') ?? [];
  if (!keys.some((field) => held.get(adapterFieldKey(adapter.id, field.name))?.after_apply === true)) return undefined;
  return guideLines(adapter);
}

/**
 * True when the key of `adapterId` may be typed by the person approving a Settings change in the page: not the
 * model's (its own form), a rented host's or remote backup's (money and their terminal rules, D110), nor
 * Flayr's (linked, never typed).
 */
const KEYS_AT_APPROVAL = (capability: string, adapterId: string): boolean =>
  !['llm', 'host', 'storage'].includes(capability) && adapterId !== FLAYR;

/** The terminal command that sets the protected values of one capability. */
function secretCommand(slug: string | undefined, capability: string): string {
  // One model key serves the whole install.
  if (capability === 'llm') return `${cardeaCommand()} setup model`;
  return `${cardeaCommand()} settings wizard ${slug ?? '<slug>'} ${capability}`;
}

/** The steps one capability's reconfiguration walks: its adapter choice, that adapter's steps, then review to verify. */
function capabilitySteps(registry: Registry, capability: string, steps: readonly PlanStep[]): PlanStep[] {
  const prefixes = registry.byCapability(capability).map((adapter) => `${adapter.id}.`);
  const tail = new Set([REVIEW_STEP_ID, APPLY_STEP_ID, VERIFY_STEP_ID]);
  return steps.filter(
    (step) =>
      step.id === adapterChoiceKey(capability) ||
      prefixes.some((prefix) => step.id.startsWith(prefix)) ||
      tail.has(step.id),
  );
}

/** Splits a plan problem into the field it names and the message; a step's own check names no field. */
function attribute(step: PlanStep, problem: string): { field: string | null; message: string } {
  const named = step.fields.find((field) => problem.startsWith(`${field.name} `));
  if (named !== undefined) return { field: named.name, message: problem };
  // A refusal led by the label (PANT-3163) is shown beside its field without the answers key.
  const worded = step.fields.find((field) => problem.startsWith(`${fieldWords(field.label)} `));
  if (worded !== undefined) return { field: worded.name, message: problem.replace(` (${worded.name})`, '') };
  const own = `${step.id}: `;
  const message = problem.startsWith(own) ? problem.slice(own.length) : problem;
  return { field: step.fields.length === 1 ? (step.fields[0]?.name ?? null) : null, message };
}

function fieldView(field: PlanField): z.infer<typeof fieldOutput> {
  const view: z.infer<typeof fieldOutput> = {
    name: field.name,
    label: field.label,
    kind: field.kind,
    required: field.required,
  };
  if (field.choices !== undefined) view.choices = [...field.choices];
  if (field.help !== undefined) view.help = field.help;
  if (field.default !== undefined) view.default = field.default;
  if (field.suggested !== undefined) view.suggested = field.suggested;
  if (field.suggestedFrom !== undefined) view.suggestedFrom = field.suggestedFrom;
  if (field.silent !== undefined) view.silent = field.silent;
  if (field.labels !== undefined) view.labels = { ...field.labels };
  if (field.display !== undefined) view.display = field.display;
  if (field.options !== undefined) view.options = field.options.map((option) => ({ ...option }));
  return view;
}

function stepView(step: PlanStep): z.infer<typeof stepOutput> {
  return {
    id: step.id,
    ...(step.skipField ? { skipField: step.skipField } : {}),
    ...(step.choiceIndex === undefined ? {} : { choiceIndex: step.choiceIndex }),
    ...(step.section === undefined ? {} : { section: { ...step.section } }),
    title: step.title,
    ...(step.help === undefined ? {} : { help: step.help }),
    fields: step.fields.map(fieldView),
    ...(step.stack === undefined ? {} : { stack: step.stack.map((row) => ({ ...row })) }),
    ...(step.grid === undefined ? {} : { grid: { rows: step.grid.rows.map((row) => ({ ...row })) } }),
  };
}

/**
 * The short names a new receptionist's suggestion avoids: those the caller may reach. Only read once
 * the name callers hear is answered, the one answer a suggestion is made from.
 */
async function reachableSlugs(
  ctx: OperationContext,
  answers: Readonly<Record<string, AnswerValue>>,
): Promise<string[]> {
  if (typeof answers[BRAND_KEY] !== 'string' || answers[BRAND_KEY].trim() === '') return [];
  try {
    const rows = await ctx.services.listReceptionists(ctx.home);
    return rows.map((row) => row.slug).filter((slug) => mayReach(ctx, slug));
  } catch {
    return [];
  }
}

async function storedRoles(ctx: OperationContext): Promise<{ roles?: RolesOnFile }> {
  try {
    return { roles: await readRolesOnFile(ctx.home) };
  } catch {
    return {};
  }
}

/** The protected values still to be typed once the receptionist exists, as empty answers. */
function pendingAfterApply(held: ReadonlyMap<string, { after_apply: boolean }>): Record<string, string> {
  return Object.fromEntries([...held].filter(([, secret]) => secret.after_apply).map(([key]) => [key, '']));
}

/** Says which wizard step still needs an answer, on the same plan the terminal wizard builds. */
export const wizardNextOperation: Operation<typeof nextInput, typeof nextOutput> = {
  name: 'wizard.next',
  description:
    'Show the next setup wizard step for the answers so far, with progress and which protected values are held. Never takes a protected value.',
  input: nextInput,
  output: nextOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, input): Promise<NextOutput> {
    const wizard = wizardServices(ctx);
    const { registry, secretPresent } = wizard;
    const secrets = secretFields(registry);

    const answeredSlug = typeof input.answers.slug === 'string' ? parseSlug(input.answers.slug) : undefined;
    const commandSlug = input.slug ?? (answeredSlug?.ok === true ? answeredSlug.slug : undefined);
    // A protected value is typed at a terminal, never sent here: refuse it, naming only the field.
    for (const key of Object.keys(input.answers)) {
      const secret = secretFieldOf(secrets, key);
      if (secret !== undefined) {
        // The page names where it is typed instead; the terminal's form keeps its command (PANT-3649).
        throw new OperationError(
          readOnPage(ctx)
            ? `${key} is a protected value; it is never sent with these answers. Type it in the page when you approve the change, on the Approvals page.`
            : `${key} is a protected value; it is never sent from a browser. Type it at a terminal: ${secretCommand(commandSlug, secret.capability)}`,
        );
      }
    }
    if (input.capability !== undefined && !registry.capabilities.includes(input.capability)) {
      throw new OperationError(
        `${input.capability} is not a capability; choose one of: ${registry.capabilities.join(', ')}`,
      );
    }
    if (input.capability !== undefined && input.slug === undefined) {
      throw new OperationError('Reconfiguring one capability needs the receptionist: pass slug.');
    }
    if (input.preset !== undefined && !TYPE_PRESETS.some((preset) => preset.id === input.preset)) {
      throw new OperationError(
        `${input.preset} is not a receptionist type; choose one of: ${TYPE_PRESETS.map((p) => p.id).join(', ')}`,
      );
    }

    const normalized = normalizeStackAnswers(
      Object.fromEntries(Object.entries(input.answers).map(([key, value]) => [key, answerAsGiven(key, value)])),
    );
    if (!normalized.ok) throw new OperationError(normalized.reason);
    const withRoles = normalizeRoleAnswers(normalized.answers);
    if (!withRoles.ok) throw new OperationError(withRoles.reason);
    const answers: Record<string, AnswerValue> = { ...withRoles.answers };
    if (input.preset !== undefined && answers[TYPE_KEY] === undefined) answers[TYPE_KEY] = input.preset;
    if (input.slug !== undefined) answers.slug = input.slug;
    const slug = typeof answers.slug === 'string' && answers.slug !== '' ? answers.slug : undefined;
    const row =
      slug === undefined ? undefined : (await ctx.services.listReceptionists(ctx.home)).find((r) => r.slug === slug);
    // The slug may be an answer, so the registry cannot check it: a limited caller learns nothing of
    // another receptionist here, not even which of its protected values are held.
    if (row !== undefined && !mayReach(ctx, row.slug)) throw new ForbiddenOperationError('wizard.next', row.slug);
    const registered = row !== undefined;
    // The suggested short name avoids the receptionists that exist; a limited caller's suggestion
    // only avoids those it may reach, so it learns nothing of the others.
    // memory.mnemosyne is offered only where a Mnemosyne server with install spaces answers (PANT-2794).
    const options = {
      settings: input.capability !== undefined,
      takenSlugs: await reachableSlugs(ctx, answers),
      mnemosyneSpaces: (await wizard.mnemosyneSpaces?.()) === true,
      // The assistants and pairings already stored (PANT-3336). A limited caller is offered none: they name
      // other receptionists. Apply reads them itself, so its pairing choices only grow.
      ...(ctx.receptionists === undefined ? await storedRoles(ctx) : {}),
    };

    // Which protected values the plan asks for and whether each is held. The plan only grows as
    // answers are added, so settle it until no new protected field appears.
    const held = new Map<string, NextOutput['protected_values'][number]>();
    for (;;) {
      const plan = buildWizardPlan(registry, presetOf(answers), answers, undefined, options);
      // A default-only step has no controls to show. The scripted apply takes the same defaults.
      if (
        input.capability === undefined &&
        plan.next &&
        plan.next.fields.length > 0 &&
        plan.next.fields.every(
          (field) => field.silent && field.default !== undefined && answers[field.name] === undefined,
        )
      ) {
        for (const field of plan.next.fields) answers[field.name] = field.default;
        continue;
      }
      const asked = plan.steps.flatMap((step) => step.fields).filter((field) => secrets.has(field.name));
      const fresh = asked.filter((field) => !held.has(field.name));
      if (fresh.length === 0) break;
      for (const field of fresh) {
        const secret = secrets.get(field.name);
        if (secret === undefined) continue;
        const present =
          row !== undefined
            ? await secretPresent(ctx.home, { slug: row.slug, adapterId: secret.adapterId, name: secret.name })
            : false;
        // A Settings change asks a missing key of the person approving it, in the page (PANT-3412).
        const atApproval =
          registered &&
          !present &&
          input.capability !== undefined &&
          KEYS_AT_APPROVAL(secret.capability, secret.adapterId);
        held.set(field.name, {
          field: field.name,
          present,
          after_apply: !registered,
          command: secretCommand(slug, secret.capability),
          ...(!registered && input.capability === undefined && secret.capability === CALENDAR_CAPABILITY
            ? { held_for_approval: true as const }
            : {}),
          ...(isOptionalKey(field) ? { optional: true as const } : {}),
          ...(atApproval ? { at_approval: true as const } : {}),
        });
        if (present || !registered || atApproval) answers[field.name] = SECRET_PROVIDED;
      }
    }

    const preset = presetOf(answers);
    const plan = buildWizardPlan(registry, preset, answers, undefined, options);
    const steps = input.capability === undefined ? plan.steps : capabilitySteps(registry, input.capability, plan.steps);
    const next =
      input.capability === undefined
        ? plan.next
        : (steps.find((step) => stepProblems(registry, preset, step.id, answers, undefined, options).length > 0) ??
          null);
    // An adapter chosen silently during setup must be editable when opened directly from settings.
    if (input.capability && next?.id === adapterChoiceKey(input.capability)) {
      for (const field of next.fields) delete field.silent;
    }
    // The secret-only account step is deferred on first setup. Both credentials share a
    // terminal command. Present it once, without adding a second question to the plan.
    const shown = next === null ? null : stepView(next);
    if (shown?.id === 'numbers.plivo.number' && held.get('numbers.plivo.AUTH_ID')?.after_apply) {
      shown.fields.unshift({
        name: 'numbers.plivo.AUTH_ID',
        label: 'Plivo Auth ID and Auth Token',
        kind: 'secret',
        required: true,
      });
    }
    // A key step deferred to the terminal takes its guide with it; the adapter's next step shows the guide instead (PANT-3360).
    if (shown !== null) {
      const guided = deferredGuide(registry, shown, held);
      if (guided !== undefined) shown.help = [...guided, shown.help].filter(Boolean).join('\n');
    }
    const index = next === null ? steps.length : steps.findIndex((step) => step.id === next.id);
    const problems =
      next === null
        ? []
        : stepProblems(registry, preset, next.id, answers, undefined, options).map((problem) =>
            attribute(next, problem),
          );
    const asked = new Set(steps.flatMap((step) => step.fields.map((field) => field.name)));
    const atApproval = [...held.values()].filter((value) => value.at_approval).map((value) => value.field);
    const reviewed = {
      ...answers,
      ...pendingAfterApply(held),
      ...Object.fromEntries(atApproval.map((field) => [field, SECRET_AT_APPROVAL])),
    };
    // The terminal's words for `review`, the browser's for its cards (PANT-3411).
    const sections = next === null ? reviewSections(steps, reviewed, adapterTitles(registry)) : [];
    const cards = next === null ? reviewSections(steps, reviewed, adapterTitles(registry), 'browser') : [];
    // What the terminal says under its review: what else is made, what waits for a person (PANT-3395).
    if (next === null && input.capability === undefined && plan.notes !== undefined) {
      sections.push({ title: NOTES_SECTION_TITLE, lines: [...plan.notes] });
      cards.push({ title: NOTES_SECTION_TITLE, lines: [...plan.notes] });
    }
    // A new receptionist's browser review opens with what pressing Create does (PANT-3458, f77).
    if (next === null && input.capability === undefined && input.slug === undefined) {
      cards.unshift({ title: CREATE_SECTION_TITLE, lines: createSectionLines(answers) });
    }

    return {
      next: shown,
      steps: steps.map((step) => ({
        id: step.id,
        title: step.title,
        ...(step.skipField ? { skipField: step.skipField } : {}),
        ...(step.section === undefined ? {} : { section: { ...step.section } }),
      })),
      unavailable: [...plan.unavailable],
      progress: { index, total: steps.length },
      problems,
      protected_values: [...held.values()].filter((value) => asked.has(value.field)),
      // The terminal's own review page; a key still to be typed after apply is listed with the command that gives it.
      review: reviewText(sections),
      review_sections: cards,
    };
  },
};

const stackInput = z.strictObject({
  /** A receptionist whose pieces to show beside the recommended set; left out for the set alone. */
  slug: slugField.optional(),
});

const stackOutput = z.strictObject({
  receptionist: z.string().nullable(),
  groups: z.array(
    z.strictObject({
      group: z.string(),
      title: z.string(),
      pieces: z.array(
        z.strictObject({
          piece: z.string(),
          label: z.string(),
          /** The adapter Cardea recommends, or null for none. */
          recommended: z.string().nullable(),
          why: z.string(),
          /** The adapter the receptionist uses now, when one was named (null for none). */
          current: z.string().nullable().optional(),
          /** Every adapter this build offers for the piece, with its cost and speed note. */
          adapters: z.array(
            z.strictObject({
              adapter: z.string(),
              title: z.string(),
              recommended: z.boolean(),
              note: z.string().nullable(),
            }),
          ),
          /** The command that changes this piece later. */
          change: z.string(),
        }),
      ),
    }),
  ),
});

/**
 * `wizard.stack`: the "How it is built" choice as data (D75): the pieces in their four groups, the
 * recommended adapter of each with why, what each adapter costs and how fast it is, and, for a
 * receptionist, what it uses now and the command that changes one piece.
 */
export const wizardStackOperation: Operation<typeof stackInput, typeof stackOutput> = {
  name: 'wizard.stack',
  description:
    'Show how a receptionist is built: the technical pieces (voice, thinking, remembering, storing), the adapter Cardea recommends for each with its cost and speed note, and, with a slug, the adapters it uses now and the command that changes one piece.',
  input: stackInput,
  output: stackOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const { registry } = wizardServices(ctx);
    let current: Map<string, string | null> | undefined;
    if (slug !== undefined) {
      const shown = await ctx.services.showSettings(ctx.home, slug);
      if (!shown.ok) throw new OperationError(shown.reason);
      current = new Map(shown.adapters.map((row) => [row.capability, row.adapter]));
      // Storage is the install's, not the receptionist's: the one every receptionist here uses.
      // Left unset, the install keeps its default, the recommended local storage.
      const installed = await openSystemStore(ctx.home);
      try {
        const stored = (await installed.installSettings()).storage_adapter;
        current.set(STORAGE_PIECE, stored ?? stackPiece(STORAGE_PIECE)?.recommended ?? null);
      } finally {
        await installed.close();
      }
    }
    const who = slug ?? '<slug>';
    return {
      receptionist: slug ?? null,
      groups: STACK_GROUPS.map((group) => ({
        group: group.id,
        title: group.title,
        pieces: group.pieces.map((piece) => {
          const offered = registry.byCapability(piece.capability).map((adapter) => ({
            id: adapter.id,
            title: adapter.title,
          }));
          const now = current?.get(piece.capability);
          return {
            piece: piece.capability,
            label: piece.label,
            recommended: piece.recommended,
            why: piece.why,
            ...(now === undefined ? {} : { current: now }),
            adapters: offered.map(({ id, title }) => ({
              adapter: id,
              title,
              recommended: id === piece.recommended,
              note: ADAPTER_NOTES[id] ?? null,
            })),
            change:
              piece.capability === STORAGE_PIECE
                ? 'cardea settings install set storage_adapter <adapter>'
                : `cardea settings wizard ${who} ${piece.capability}`,
          };
        }),
      })),
    };
  },
};
