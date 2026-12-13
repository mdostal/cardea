// Setup as the operations see it (R0.16): `init` and `receptionist.add` hand over an answers
// document and get back what was created. Both run the same plan, the same rules and the same apply
// as the terminal wizard, without a terminal: the runner's scripted front end takes declared
// defaults, refuses a missing or unusable answer naming the field, and can never set `may_respond`.
//
// The terminal front end is `collectAnswers`: it walks a person through the plan and returns the
// answers and the protected values they typed. The CLI then calls the operation with them, so what
// a person typed is checked and applied by exactly the code a script reaches.
import type { Answers, Registry, Secret } from '@cardea/conversation';
import type { HomeRuntime } from '../core/adapters.js';
import { inspectAdapter } from '../core/doctor.js';
import { addProblem, initInstance, initOutlook, recoverLeftovers } from '../core/init.js';
import type { HomePath } from '../home/resolve.js';
import { blurbField, brandField } from '../operations/ops/fields.js';
import type {
  CreateResult,
  InitResult,
  OperationServices,
  SettingsWizardResult,
  SetupRequest,
} from '../operations/types.js';
import { createSettingsChooser, createSettingsServices, receptionistSettings } from '../settings/service.js';
import { parseSlug, type Slug } from '../store/slug.js';
import {
  type ApplyFaults,
  type ApplyResult,
  applyCapabilityWizard,
  applyWizard,
  capabilityScope,
  reconfigurable,
  withoutSecretMarkers,
} from './apply.js';
import { buildWizardPlan } from './plan.js';
import { runWizard, type WizardApplyInput, WizardCancelled, type WizardPrompter, type WizardScope } from './runner.js';
import { BLURB_KEY, BRAND_KEY, presetOf, SLUG_KEY } from './steps/core.js';

export interface SetupCore {
  /** The adapter registry of this build, from the composition root. */
  registry: Registry;
  /** Opens a home for the check that follows apply; supplied by the composition root. */
  open(home: HomePath): HomeRuntime;
  /** Test seam: faults and kills injected into apply. */
  faults?: ApplyFaults;
  /** Test seam: the OS account recorded with the choices. */
  osUser?: () => string;
}

/** What a finished setup reports besides what it created. */
interface SetupNotes {
  /** The capabilities the type asks about that no adapter serves in this version. */
  unavailable: string[];
  /** What the check after apply found wrong, one line each; empty when the receptionist is in order. */
  problems: string[];
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The check after apply: the doctor of every adapter the new receptionist's stored settings name,
 * for that receptionist. A `fail` or `warn` finding is a problem; a missing required secret is one.
 */
async function checkReceptionist(core: SetupCore, home: HomePath, slug: Slug): Promise<string[]> {
  const runtime = core.open(home);
  const chooser = createSettingsChooser(home);
  try {
    const row = await runtime.access.receptionist(slug);
    if (row === undefined) return [`${slug} is not in the registry after setup.`];
    if (row.state !== 'ready') return [`${slug} is ${row.state}${row.lastError ? ` (${row.lastError})` : ''}.`];
    const problems: string[] = [];
    const { adapters } = await chooser.forReceptionist(slug);
    for (const [capability, choice] of Object.entries(adapters)) {
      if (choice === null) continue;
      const adapter = core.registry.get(choice.id);
      // An adapter this build does not have is the settings check's to report, at start.
      if (adapter === undefined || adapter.capability !== capability) continue;
      const { findings } = await inspectAdapter(runtime.access.doctorTarget(row, adapter));
      for (const finding of findings) {
        if (finding.level !== 'fail' && finding.level !== 'warn') continue;
        problems.push(`${finding.level}: ${finding.message}${finding.fix ? ` Fix: ${finding.fix}` : ''}`);
      }
    }
    return problems;
  } catch (error) {
    return [`The check after setup could not run: ${text(error)}`];
  } finally {
    await chooser.close();
    await runtime.close();
  }
}

/** Runs the plan on the answers with no terminal, then apply, then the check. */
async function runSetup(
  core: SetupCore,
  home: HomePath,
  mode: 'init' | 'add',
  slug: Slug,
  request: SetupRequest,
): Promise<{ ok: true; applied: ApplyResult & { ok: true }; notes: SetupNotes } | { ok: false; reason: string }> {
  let applied: ApplyResult | undefined;
  let problems: string[] = [];
  const result = await runWizard({
    registry: core.registry,
    scripted: true,
    answers: request.answers,
    ...(request.secrets ? { secrets: request.secrets } : {}),
    apply: async (input) => {
      applied = await applyWizard(
        {
          home,
          registry: core.registry,
          mode,
          by: request.by,
          ...(core.faults ? { faults: core.faults } : {}),
          ...(core.osUser ? { osUser: core.osUser } : {}),
        },
        input,
      );
      return applied.ok ? { ok: true } : applied;
    },
    verify: async () => {
      problems = await checkReceptionist(core, home, slug);
      return { ok: problems.length === 0, lines: problems };
    },
  });
  if (!result.ok) return result;
  if (applied === undefined || !applied.ok) return { ok: false, reason: 'Setup ended without creating anything.' };
  const { unavailable } = buildWizardPlan(core.registry, presetOf(result.answers), result.answers);
  return { ok: true, applied, notes: { unavailable, problems } };
}

function slugOf(answers: Answers): { ok: true; slug: Slug } | { ok: false; reason: string } {
  return parseSlug(String(answers[SLUG_KEY] ?? ''));
}

/** The scope of a `settings wizard` run on this receptionist, from its stored type and adapters. */
async function scopeOf(
  core: SetupCore,
  home: HomePath,
  slug: Slug,
  capability: string,
): Promise<{ ok: true; scope: WizardScope } | { ok: false; reason: string }> {
  const read = await receptionistSettings(home, slug);
  if (!read.ok) return read;
  return capabilityScope(core.registry, read.settings.document, capability);
}

/** The `init`, `receptionist.add` and `settings.wizard` functions of `ctx.services`, over the wizard's plan and apply. */
export function createSetupServices(
  core: SetupCore,
): Pick<OperationServices, 'initInstance' | 'createReceptionist' | 'settingsWizard'> {
  const settings = createSettingsServices({
    registry: core.registry,
    ...(core.osUser ? { osUser: core.osUser } : {}),
  });
  return {
    async settingsWizard(home, request): Promise<SettingsWizardResult> {
      const scoped = await scopeOf(core, home, request.slug, request.capability);
      if (!scoped.ok) return scoped;
      const { scope } = scoped;
      let applied: SettingsWizardResult | undefined;
      const result = await runWizard({
        registry: core.registry,
        scope,
        scripted: true,
        answers: request.answers,
        ...(request.secrets ? { secrets: request.secrets } : {}),
        apply: async (input) => {
          applied = await applyCapabilityWizard(
            {
              home,
              registry: core.registry,
              settings,
              by: request.by,
              ...(core.faults ? { faults: core.faults } : {}),
            },
            scope,
            request.slug,
            input,
          );
          return applied.ok ? { ok: true } : applied;
        },
      });
      if (!result.ok) return result;
      return applied ?? { ok: false, reason: 'The wizard ended without changing anything.' };
    },

    async initInstance(home, request): Promise<InitResult> {
      const slug = slugOf(request.answers);
      if (!slug.ok) return slug;
      // What a crashed run left is cleared, or refused, before anything is asked or created.
      const leftover = await recoverLeftovers(home);
      if (leftover !== undefined) return { ok: false, reason: leftover };
      const outlook = await initOutlook(home, slug.slug);
      if (!outlook.ok) return outlook;
      if (outlook.receptionist === 'exists') {
        // Nothing is asked of answers that will not be used: an existing receptionist is left as it is.
        const brand = brandField.safeParse(request.answers[BRAND_KEY]);
        const blurb = blurbField.safeParse(request.answers[BLURB_KEY] ?? '');
        return initInstance(home, {
          slug: slug.slug,
          brand: brand.success ? brand.data : '',
          blurb: blurb.success ? blurb.data : '',
        });
      }
      const run = await runSetup(core, home, 'init', slug.slug, request);
      if (!run.ok) return run;
      const { created, existed, recovered } = run.applied;
      return { ok: true, home, slug: slug.slug, created, existed, ...(recovered ? { recovered } : {}), ...run.notes };
    },

    async createReceptionist(home, request): Promise<CreateResult> {
      const slug = slugOf(request.answers);
      if (!slug.ok) return slug;
      const problem = (await recoverLeftovers(home)) ?? (await addProblem(home, slug.slug));
      if (problem !== undefined) return { ok: false, reason: problem };
      const run = await runSetup(core, home, 'add', slug.slug, request);
      if (!run.ok) return run;
      return { ok: true, slug: slug.slug, recovered: run.applied.recovered !== undefined, ...run.notes };
    },
  };
}

export type CollectedAnswers =
  | {
      ok: true;
      answers: Answers;
      secrets: ReadonlyMap<string, Secret>;
      /** True when a person confirmed the change at the review, which counts as its confirmation. */
      confirmed?: boolean;
    }
  | { ok: false; reason: string };

/**
 * The terminal front end: asks a person for whatever `answers` (the flags) leaves open, shows the
 * review and returns the answers with the protected values typed at the masked prompt beside them.
 * Nothing is created here; the caller hands both to the operation.
 */
export async function collectAnswers(opts: {
  registry: Registry;
  prompter: WizardPrompter;
  answers: Answers;
  /** Set for `settings wizard`: the answers name a receptionist of this home and the capability to reconfigure. */
  scope?: CollectScope;
}): Promise<CollectedAnswers> {
  if (opts.scope !== undefined) return collectCapability(opts, opts.scope);
  let collected: WizardApplyInput | undefined;
  const result = await runWizard({
    registry: opts.registry,
    scripted: false,
    answers: opts.answers,
    prompter: opts.prompter,
    apply: async (input) => {
      collected = input;
      return { ok: true };
    },
  });
  if (!result.ok) return result;
  if (collected === undefined) return { ok: false, reason: 'Setup ended before the review. Nothing was created.' };
  const { answers, secrets } = collected as WizardApplyInput;
  return { ok: true, answers: withoutSecretMarkers(answers, secrets), secrets };
}

/** What `settings wizard` tells the terminal front end: which home its receptionist lives in. */
export interface CollectScope {
  wizard: 'capability';
  home: HomePath;
}

/** The answers keys `settings wizard` carries besides the capability's own questions. */
const CAPABILITY_KEY = 'capability';

/**
 * The terminal front end of `settings wizard`: asks for the capability when none was named, then
 * that capability's steps only, with the adapter in use as what Enter keeps. A person confirmed the
 * change at the review, which the returned `confirmed` records.
 */
async function collectCapability(
  opts: { registry: Registry; prompter: WizardPrompter; answers: Answers },
  scope: CollectScope,
): Promise<CollectedAnswers> {
  const { [SLUG_KEY]: slugAnswer, [CAPABILITY_KEY]: named, ...rest } = opts.answers;
  const slug = parseSlug(String(slugAnswer ?? ''));
  if (!slug.ok) return slug;
  const read = await receptionistSettings(scope.home, slug.slug);
  if (!read.ok) return read;
  let capability = typeof named === 'string' ? named : undefined;
  if (capability === undefined || capability === '') {
    const choices = reconfigurable(opts.registry, read.settings.document);
    opts.prompter.step(
      'Choose what to reconfigure',
      `Only that capability's questions are asked; nothing else changes.`,
    );
    const field = { name: CAPABILITY_KEY, label: 'Capability', kind: 'choice' as const, required: true, choices };
    try {
      const answer = await opts.prompter.ask(field, (value) =>
        typeof value === 'string' && choices.includes(value) ? undefined : `choose one of: ${choices.join(', ')}.`,
      );
      capability = String(answer);
    } catch (error) {
      if (error instanceof WizardCancelled)
        return { ok: false, reason: 'The wizard was cancelled. Nothing was changed.' };
      throw error;
    }
  }
  const scoped = capabilityScope(opts.registry, read.settings.document, capability);
  if (!scoped.ok) return scoped;
  let collected: WizardApplyInput | undefined;
  const result = await runWizard({
    registry: opts.registry,
    scope: scoped.scope,
    scripted: false,
    answers: rest,
    prompter: opts.prompter,
    apply: async (input) => {
      collected = input;
      return { ok: true };
    },
  });
  if (!result.ok)
    return result.cancelled ? { ok: false, reason: 'The wizard was cancelled. Nothing was changed.' } : result;
  if (collected === undefined) return { ok: false, reason: 'The wizard ended before the review. Nothing was changed.' };
  const { answers, secrets } = collected as WizardApplyInput;
  return {
    ok: true,
    answers: { ...withoutSecretMarkers(answers, secrets), [SLUG_KEY]: slug.slug, [CAPABILITY_KEY]: capability },
    secrets,
    confirmed: true,
  };
}
