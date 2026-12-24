import { BOOKING_CAPABILITY } from '../capabilities.js';
// The wizard plans a capability change. Only this settings service applies the choice
// and rolls back staged secrets if the audited adapter change fails.

import type { Answers, Registry, Secret } from '@cardea/conversation';
import {
  BOOKING_GOOGLE_CALENDAR_FIELD,
  BOOKING_GOOGLE_ID,
  isSecondaryCalendarId,
} from '../adapters/booking/google/index.js';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import type { HomePath } from '../home/resolve.js';
import type {
  AnswerRuleSettings,
  ChangeBy,
  OperationServices,
  SettingsServices,
  SettingsWizardRequest,
  SettingsWizardResult,
} from '../operations/types.js';
import type { Slug } from '../store/slug.js';
import {
  type ApplyFaults,
  capabilityScope,
  heldForCopies,
  type PlannedSecret,
  planCapability,
  tryCalendar,
} from '../wizard/apply.js';
import { bookingChoice, checkBookingEvent } from '../wizard/booking-event.js';
import { adapterFieldKey } from '../wizard/plan.js';
import { runWizard, type WizardApplyInput, type WizardScope } from '../wizard/runner.js';
import type { SetupCore } from '../wizard/setup.js';
import { ANSWERS_SECTION, answeringEnabled, answersChange } from '../wizard/steps/answers.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import { createSettingsServices, invitationsNeedAPerson, receptionistSettings } from './service.js';

/** The scope of a `settings wizard` run on this receptionist, from its stored type and adapters. */
async function scopeOf(
  core: SetupCore,
  home: HomePath,
  slug: Slug,
  capability: string,
): Promise<{ ok: true; scope: WizardScope } | { ok: false; reason: string }> {
  const read = await receptionistSettings(home, slug);
  if (!read.ok) return read;
  return capabilityScope(core.registry, read.settings.document, capability, [], slug);
}

/**
 * The calendar Cardea made in the concierge account after Google's consent in the browser (PANT-3414). It is an
 * answer, but an approval's answers are fixed when it is asked, so it comes beside the protected values instead.
 */
export const MADE_CALENDAR = adapterFieldKey(BOOKING_GOOGLE_ID, BOOKING_GOOGLE_CALENDAR_FIELD);

/** Moves the made calendar into the answers: only for a booking change that named no calendar itself. */
function withMadeCalendar(
  request: SettingsWizardRequest,
): { ok: true; answers: Answers; secrets?: ReadonlyMap<string, Secret> } | { ok: false; reason: string } {
  const made = request.secrets?.get(MADE_CALENDAR);
  if (request.secrets === undefined || made === undefined)
    return { ok: true, answers: request.answers, ...(request.secrets ? { secrets: request.secrets } : {}) };
  const secrets = new Map(request.secrets);
  secrets.delete(MADE_CALENDAR);
  const id = made.reveal();
  const named = String(request.answers[MADE_CALENDAR] ?? '').trim();
  if (request.capability !== BOOKING_CAPABILITY || named !== '' || !isSecondaryCalendarId(id))
    return refused('The calendar Cardea made does not fit this change. Nothing was changed.');
  return { ok: true, answers: { ...request.answers, [MADE_CALENDAR]: id }, secrets };
}

export function createSettingsWizard(core: SetupCore): OperationServices['settingsWizard'] {
  const settings = createSettingsServices({
    registry: core.registry,
    ...(core.osUser ? { osUser: core.osUser } : {}),
  });
  return async (home, request) => {
    const scoped = await scopeOf(core, home, request.slug, request.capability);
    if (!scoped.ok) return scoped;
    const { scope } = scoped;
    const given = withMadeCalendar(request);
    if (!given.ok) return given;
    let applied: SettingsWizardResult | undefined;
    const result = await runWizard({
      registry: core.registry,
      scope,
      scripted: true,
      answers: given.answers,
      mnemosyneSpaces: (await core.mnemosyneSpaces?.()) === true,
      ...(given.secrets ? { secrets: given.secrets } : {}),
      apply: async (input) => {
        if (scope.capability === ANSWERS_SECTION) {
          applied = await applyAnswers(settings, home, request, input.answers);
          return applied.ok ? { ok: true } : applied;
        }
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
  };
}

/** Stores what the answering steps say. Letting callers hear more needs the person at the review (D41). */
async function applyAnswers(
  settings: AnswerRuleSettings,
  home: HomePath,
  { slug, by }: Pick<SettingsWizardRequest, 'slug' | 'by'>,
  answers: Answers,
): Promise<SettingsWizardResult> {
  const shown = await settings.showAnswerRules(home, slug);
  if (!shown.ok) return shown;
  const same = { ok: true, receptionist: slug, capability: ANSWERS_SECTION, adapter: null } as const;
  // Declined where there are no rules: there is nothing to turn off.
  if (shown.answers === null && !answeringEnabled(answers))
    return { ...same, changed: false, revision: shown.revision };
  const result = await settings.setAnswerRules(home, { slug, change: answersChange(answers) }, by);
  return result.ok ? { ...same, changed: result.changed, revision: result.revision } : result;
}

const REDACTED = '[redacted]';
/** Shorter values are not searched for: replacing them would garble ordinary words. */
const SCRUB_MIN_LENGTH = 4;

const refused = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface CapabilityApplyContext {
  home: HomePath;
  registry: Registry;
  /** The settings service that stores the choice and its audit row. */
  settings: Pick<SettingsServices, 'setAdapter'>;
  /** Who runs it and how they confirmed; replacing the adapter in use needs `confirmedVia`. */
  by: ChangeBy;
  faults?: ApplyFaults;
}

/** Applies a finished single-capability run: its protected values, then its adapter choice. See the comment above. */
async function applyCapabilityWizard(
  ctx: CapabilityApplyContext,
  scope: WizardScope,
  slug: Slug,
  input: WizardApplyInput,
): Promise<SettingsWizardResult> {
  const { home, faults } = ctx;
  const { capability } = scope;
  const backend = createLocalSecretBackend({ home, env: {} });
  let held: WizardApplyInput['held'];
  try {
    held = await heldForCopies(slug, capability, input.answers, (key) => backend.read(key));
  } catch (error) {
    return refused(`reading secrets.env failed (${text(error)}). Nothing was changed.`);
  }
  const planned = planCapability(ctx.registry, scope, slug, { ...input, held }, ctx.by);
  if (!planned.ok) return refused(`${planned.reason} Nothing was changed.`);
  if (capability === CALENDAR_CAPABILITY) {
    // Both before a protected value is written: who may change what counts as an invitation, and whether
    // the calendar can be read at all.
    const person = await invitationsNeedAPerson(home, slug, planned.invitations, ctx.by);
    if (!person.ok) return person;
    const tried = await tryCalendar(ctx.registry, { slug, brand: slug }, planned.choice, planned.secrets);
    if (!tried.ok) return refused(`${tried.reason} Nothing was changed.`);
  }
  if (capability === BOOKING_CAPABILITY) {
    if (ctx.by.via !== 'cli') return refused('Set up booking at the terminal.');
    const event = await checkBookingEvent(ctx.registry, input.answers, input.secrets, slug);
    if (!event.ok) return refused(event.reason);
  }
  const scrub = (message: string): string => {
    let out = message;
    for (const { value } of planned.secrets) {
      const plain = value.reveal();
      if (plain.length >= SCRUB_MIN_LENGTH) out = out.split(plain).join(REDACTED);
    }
    return out;
  };

  let stage = 'reading secrets.env';
  const written: { secret: PlannedSecret; before: string | undefined }[] = [];
  try {
    const before = new Map<PlannedSecret, string | undefined>();
    for (const secret of planned.secrets) before.set(secret, await backend.read(secret.key));
    for (const secret of planned.secrets) {
      stage = `storing the protected value ${secret.field}`;
      await faults?.hit('at-secret-write', secret.field);
      await backend.write(secret.key, secret.value.reveal());
      written.push({ secret, before: before.get(secret) });
    }
    stage = `changing the ${capability} adapter`;
    const { choice, invitations } = planned;
    const result = await ctx.settings.setAdapter(
      home,
      {
        slug,
        capability,
        adapter: choice?.id ?? null,
        ...(choice ? { settings: choice.settings } : {}),
        booking: bookingChoice(input.answers),
        ...(invitations ? { invitations } : {}),
      },
      ctx.by,
    );
    if (!result.ok) throw new Error(result.reason);
    const stored = written.some(({ secret, before }) => before !== secret.value.reveal());
    return {
      ok: true,
      receptionist: slug,
      capability,
      adapter: choice?.id ?? null,
      changed: result.changed || stored,
      revision: result.revision,
    };
  } catch (error) {
    const left: string[] = [];
    for (const { secret, before } of written.reverse()) {
      try {
        if (before === undefined) await backend.remove(secret.key);
        else await backend.write(secret.key, before);
      } catch {
        left.push(secret.field);
      }
    }
    const outcome =
      left.length === 0
        ? 'Nothing was changed: the protected values this run wrote were put back as they were.'
        : `The rollback could not put back: ${left.join(', ')}. Run the same command again.`;
    return refused(`${stage} failed (${scrub(text(error))}). ${outcome}`);
  }
}
