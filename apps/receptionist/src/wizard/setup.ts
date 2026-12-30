// Setup as the operations see it (R0.16): `init` and `receptionist.add` hand over an answers
// document and get back what was created. Both run the same plan, the same rules and the same apply
// as the terminal wizard, without a terminal: the runner's scripted front end takes declared
// defaults, refuses a missing or unusable answer naming the field, and can never set `may_respond`.
//
// The terminal front end is `collectAnswers`: it walks a person through the plan and returns the
// answers and the protected values they typed. The CLI then calls the operation with them, so what
// a person typed is checked and applied by exactly the code a script reaches.
import type { Answers, Registry, Scope, Secret } from '@cardea/conversation';
import { CALENDAR_CALCOM_ID } from '../adapters/calendar/calcom/index.js';
import { CALENDAR_CALDAV_ID } from '../adapters/calendar/caldav/index.js';
import { CALENDAR_CALENDLY_ID } from '../adapters/calendar/calendly/settings.js';
import { CALENDAR_ICS_FEED_ID } from '../adapters/calendar/ics-feed/index.js';
import { type NumbersAdapter, NumbersError } from '../contracts/numbers.js';
import { withApprovalsStore } from '../control/approvals/store.js';
import type { HomeRuntime } from '../core/adapters.js';
import { inspectAdapter } from '../core/doctor.js';
import {
  addProblem,
  initInstance,
  initOutlook,
  isInitialised,
  listReceptionists,
  recoverLeftovers,
} from '../core/init.js';
import type { HomePath } from '../home/resolve.js';
import { blurbField, brandField } from '../operations/ops/fields.js';
import type {
  CalendarSetupNote,
  CreateResult,
  InitResult,
  MadeRole,
  OperationServices,
  SetupRequest,
} from '../operations/types.js';
import type { OperatorAddressService } from '../operator-address/service.js';
import type { PhoneSetup } from '../phone/setup.js';
import { phoneSetupCommand } from '../phone/start-hook.js';
import { createSettingsChooser, receptionistSettings } from '../settings/service.js';
import { createSettingsWizard } from '../settings/wizard.js';
import { spokenName } from '../store/answers-for.js';
import { parseSlug, type Slug } from '../store/slug.js';
import type { WhereServices } from '../where/services.js';
import { chooseNumberAtTerminal, numberLeftOpen } from './actions.js';
import { ADAPTER_ANSWERS } from './adapter-answers.js';
import {
  type ApplyFaults,
  type ApplyResult,
  applyWizard,
  capabilityScope,
  type HeldCalendar,
  isCalendarKey,
  reconfigurable,
  withoutSecretMarkers,
} from './apply.js';
import { settleBooking } from './booking-google.js';
import { confirmPrivateCalendar, settleCalendar } from './calendar-read.js';
import { choiceWords } from './choice-words.js';
import { adapterChoiceKey, adapterFieldKey, buildWizardPlan, NO_ADAPTER } from './plan.js';
import { readRolesOnFile } from './roles-on-file.js';
import {
  runWizard,
  type SetupProgress,
  type WizardApplyInput,
  WizardCancelled,
  type WizardPrompter,
} from './runner.js';
import { sayableEntries } from './sayable.js';
import { ANSWERS_SECTION } from './steps/answers.js';
import {
  BLURB_KEY,
  BRAND_KEY,
  CALENDAR_CAPABILITY,
  keysLeftForLater,
  NUMBERS_CAPABILITY,
  presetOf,
  SLUG_KEY,
} from './steps/core.js';
import { settleAddress } from './steps/operator-address.js';
import { PHONE_BUY_KEY, PHONE_NUMBER_KEY, phoneIntentFrom } from './steps/phone.js';
import type { RolesOnFile } from './steps/roles.js';
import { settleWhere } from './where-setup.js';

export interface SetupCore {
  /** The adapter registry of this build, from the composition root. */
  registry: Registry;
  /** Opens a home for the check that follows apply; supplied by the composition root. */
  open(home: HomePath): HomeRuntime;
  /** Carries out the phone path's staged effects after apply; without it a phone path stays pending. */
  phone?: PhoneSetup;
  /** Installs the user service and checks a local model after apply (s11-where-it-runs). */
  where?: WhereServices;
  operatorAddress?: OperatorAddressService;
  /** Test seam: faults and kills injected into apply. */
  faults?: ApplyFaults;
  /** Test seam: the OS account recorded with the choices. */
  osUser?: () => string;
  /** Whether a Mnemosyne server with install spaces answers here; without it `memory.mnemosyne` is not offered (PANT-2794). */
  mnemosyneSpaces?: () => Promise<boolean>;
}

/** What a finished setup reports besides what it created. */
interface SetupNotes {
  /** The capabilities the type asks about that no adapter serves in this version. */
  unavailable: string[];
  /** What the check after apply found wrong, one line each; empty when the receptionist is in order. */
  problems: string[];
  /** Where the phone path stands, when the answers asked for one. */
  phone?: { state: 'ready' | 'pending'; lines: string[] };
  /** What "Where it runs" did or left for the terminal, when it asked anything. */
  where?: string[];
  /** The calendar chosen away from the terminal, waiting for a person's approval (D41). */
  calendar?: CalendarSetupNote;
  /** Every role this run made and who does it, the main one first (PANT-3395). */
  made?: readonly MadeRole[];
}

/** Where a person in the browser connects a calendar setup left out: the Calendar page, never a command (PANT-3649). */
export const CALENDAR_ON_THE_PAGE = 'Connect it later on the Calendar page with Connect a calendar.';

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

/**
 * Turns a calendar chosen away from the terminal into one pending `settings.wizard` approval (D41). The
 * request carries the answers of the calendar's own steps only, as that wizard asks them of the new
 * receptionist; the link waits apart and reaches the calendar only when a person approves it.
 */
async function requestCalendar(
  core: SetupCore,
  home: HomePath,
  slug: Slug,
  held: HeldCalendar,
  by: SetupRequest['by'],
): Promise<CalendarSetupNote> {
  const read = await receptionistSettings(home, slug);
  if (!read.ok) throw new Error(read.reason);
  const scoped = capabilityScope(core.registry, read.settings.document, CALENDAR_CAPABILITY, [], slug);
  if (!scoped.ok) throw new Error(scoped.reason);
  const plan = buildWizardPlan(core.registry, scoped.scope.preset, held.answers, CALENDAR_CAPABILITY);
  const fields = plan.steps.flatMap((step) => step.fields);
  const asked = new Set(fields.map((field) => field.name));
  const answers = Object.fromEntries(Object.entries(held.answers).filter(([key]) => asked.has(key)));
  const secrets = new Map([...held.secrets].filter(([key]) => asked.has(key)));
  const adapter = held.adapter ?? 'no calendar';
  const pending = await withApprovalsStore(home, (store) =>
    store.request({
      operation: 'settings.wizard',
      receptionistSlug: slug,
      input: { slug, capability: CALENDAR_CAPABILITY, ...answers },
      summary: `Set up the calendar of ${slug} as chosen in the browser: ${adapter}${secrets.size > 0 ? ', with its protected values kept secret until approved' : ''}.`,
      surface: by.via,
      held: secrets,
    }),
  );
  const minutes = Math.max(1, Math.round((pending.expiresAt - Date.now()) / 60_000));
  return {
    approval: pending.id,
    lines: [
      `calendar: ${adapter} waits for your approval at the terminal: cardea approve ${pending.id} (or cardea refuse ${pending.id}) within ${minutes} minutes. Until then nothing of it is used${secrets.size > 0 ? ' and its protected values are kept secret' : ''}.`,
    ],
  };
}

/**
 * The calendars whose sign-in a browser may type and leave waiting (PANT-3072). Google is not one:
 * its permission is granted only in a browser opened from the terminal, so it is refused as before.
 */
const BROWSER_CALENDARS: ReadonlySet<string> = new Set([
  CALENDAR_ICS_FEED_ID,
  CALENDAR_CALCOM_ID,
  CALENDAR_CALENDLY_ID,
  CALENDAR_CALDAV_ID,
]);

/**
 * A calendar chosen away from the terminal with a protected value left empty (PANT-3072): a pending
 * approval could not set it up, since approving asks for nothing. The run goes on without the calendar,
 * its answers dropped, and the calendar is set up at the terminal instead. `undefined` when no calendar
 * is chosen, the run is at the terminal, or every protected value it asks for was given.
 */
function calendarLeftEmpty(
  registry: Registry,
  request: SetupRequest,
  mnemosyneSpaces: boolean,
): { adapter: string; answers: Answers } | undefined {
  const choiceKey = adapterChoiceKey(CALENDAR_CAPABILITY);
  const adapter = request.answers[choiceKey];
  if (request.by.via === 'cli' || typeof adapter !== 'string' || !BROWSER_CALENDARS.has(adapter)) return undefined;
  const plan = buildWizardPlan(registry, presetOf(request.answers), request.answers, undefined, { mnemosyneSpaces });
  const missing = plan.steps
    .flatMap((step) => step.fields)
    .some(
      (field) =>
        field.kind === 'secret' &&
        field.required &&
        field.name.startsWith(adapterFieldKey(adapter, '')) &&
        request.secrets?.has(field.name) !== true,
    );
  if (!missing) return undefined;
  const kept = Object.entries(request.answers).filter(([key]) => !isCalendarKey(key, adapter));
  return { adapter, answers: { ...Object.fromEntries(kept), [choiceKey]: NO_ADAPTER } };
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
  let phone: SetupNotes['phone'];
  let where: string[] = [];
  let calendar: CalendarSetupNote | undefined;
  const mnemosyneSpaces = (await core.mnemosyneSpaces?.()) === true;
  const leftEmpty = calendarLeftEmpty(core.registry, request, mnemosyneSpaces);
  if (leftEmpty !== undefined) {
    calendar = {
      lines: [
        request.by.onPage === true
          ? `calendar: ${leftEmpty.adapter} not set up: what it needs to sign in was left empty. ${CALENDAR_ON_THE_PAGE}`
          : `calendar: ${leftEmpty.adapter} not set up: what it needs to sign in was left empty. Set it up at the terminal: cardea settings wizard ${slug} ${CALENDAR_CAPABILITY}`,
      ],
    };
  }
  const result = await runWizard({
    registry: core.registry,
    scripted: true,
    // From the browser or an AI client: each key still needed is listed with the command that gives it.
    keysLater: request.keysLater ?? request.by.via === 'api',
    answers: leftEmpty?.answers ?? request.answers,
    mnemosyneSpaces,
    ...(await rolesOption(home)),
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
      if (!applied.ok) return applied;
      // The receptionist exists now. Finding, buying and binding its number come after, and a
      // failure there leaves the receptionist in place with its phone path pending.
      if (applied.phone !== undefined) {
        const retry = `Run ${phoneSetupCommand(slug)} to finish it.`;
        if (keysLeftForLater(input.answers)) {
          // A carrier key waits (PANT-2743): nothing is bought or bound, so no call reaches this
          // receptionist until the key is given and the phone is finished.
          const reason = 'a carrier key is given later';
          if (core.phone !== undefined) await core.phone.defer(home, slug, applied.phone, reason);
          phone = {
            state: 'pending',
            lines: [`phone: pending (${reason}). Once it is given, run ${phoneSetupCommand(slug)} to finish it.`],
          };
        } else if (core.phone === undefined) {
          phone = { state: 'pending', lines: [`This build has no phone setup wired. ${retry}`] };
        } else if (request.by.via !== 'cli') {
          // A remote client never buys or binds (D41): what it asked for is kept for a person, on the browser's
          // Phone line page (PANT-3453) or at the terminal.
          const reason = 'a person finishes it in the browser under Settings, Phone line';
          await core.phone.defer(home, slug, applied.phone, reason);
          phone = { state: 'pending', lines: [`phone: pending (${reason}). ${retry}`] };
        } else {
          const outcome = await core.phone.finish(home, slug, request.by, applied.phone);
          phone =
            outcome.state === 'ready'
              ? { state: 'ready', lines: outcome.lines }
              : {
                  state: 'pending',
                  lines: [...outcome.lines, `phone: pending (${outcome.reason ?? 'not finished'}). ${retry}`],
                };
        }
      }
      where = await settleWhere(core.where, home, slug, input.answers, request.by);
      where.push(...(await settleAddress(core.operatorAddress, home, input.answers, request.by)));
      if (applied.calendar !== undefined) {
        // The receptionist stays either way: a calendar that could not be put up for approval is set up at the terminal.
        try {
          calendar = await requestCalendar(core, home, slug, applied.calendar, request.by);
        } catch (error) {
          where = [
            ...where,
            request.by.onPage === true
              ? `calendar: not set up (${text(error)}). ${CALENDAR_ON_THE_PAGE}`
              : `calendar: not set up (${text(error)}); run cardea settings wizard ${slug} ${CALENDAR_CAPABILITY} at the terminal.`,
          ];
        }
      }
      return { ok: true };
    },
    verify: async () => {
      problems = await checkReceptionist(core, home, slug);
      for (const one of (applied?.ok === true ? applied.made : undefined) ?? []) {
        if (one.slug === slug) continue;
        for (const problem of await checkReceptionist(core, home, one.slug)) problems.push(`${one.slug}: ${problem}`);
      }
      return { ok: problems.length === 0, lines: problems };
    },
  });
  if (!result.ok) return result;
  if (applied === undefined || !applied.ok) return { ok: false, reason: 'Setup ended without creating anything.' };
  const { unavailable } = buildWizardPlan(core.registry, presetOf(result.answers), result.answers, undefined, {
    mnemosyneSpaces,
  });
  return {
    ok: true,
    applied,
    notes: {
      unavailable,
      problems: applied.characterWarning ? [...problems, `warn: ${applied.characterWarning}`] : problems,
      ...(phone === undefined ? {} : { phone }),
      ...(where.length === 0 ? {} : { where }),
      ...(calendar === undefined ? {} : { calendar }),
      ...(applied.made === undefined ? {} : { made: applied.made }),
    },
  };
}

function slugOf(answers: Answers): { ok: true; slug: Slug } | { ok: false; reason: string } {
  return parseSlug(String(answers[SLUG_KEY] ?? ''));
}

/** The `init`, `receptionist.add` and `settings.wizard` functions of `ctx.services`, over the wizard's plan and apply. */
export function createSetupServices(
  core: SetupCore,
): Pick<OperationServices, 'initInstance' | 'createReceptionist' | 'receptionistProblem' | 'settingsWizard'> {
  return {
    settingsWizard: createSettingsWizard(core),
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

    async receptionistProblem(home, request): Promise<string | undefined> {
      const slug = slugOf(request.answers);
      if (!slug.ok) return slug.reason;
      const problem = await addProblem(home, slug.slug);
      if (problem !== undefined) return problem;
      const mnemosyneSpaces = (await core.mnemosyneSpaces?.()) === true;
      // The same questions the real run answers, with nothing applied at the end.
      const result = await runWizard({
        registry: core.registry,
        scripted: true,
        keysLater: request.keysLater ?? request.by.via === 'api',
        answers: calendarLeftEmpty(core.registry, request, mnemosyneSpaces)?.answers ?? request.answers,
        mnemosyneSpaces,
        ...(await rolesOption(home)),
        ...(request.secrets ? { secrets: request.secrets } : {}),
        apply: async () => ({ ok: true }),
      });
      return result.ok ? undefined : result.reason;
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
  /**
   * For `settings wizard`, the answers name a receptionist of this home and the capability to
   * reconfigure; for `receptionist add`, the home whose short names the suggestion avoids.
   */
  scope?: CollectScope;
  /** Whether a Mnemosyne server with install spaces answers here; without it `memory.mnemosyne` is not offered (PANT-2794). */
  mnemosyneSpaces?: () => Promise<boolean>;
  /** Set at a real terminal: typed keys are checked live against their provider (PANT-3360). */
  checkKeys?: typeof globalThis.fetch;
  /** Where the answers are kept between runs, so setup left part way picks up at the same step (PANT-3360). */
  progress?: SetupProgress;
}): Promise<CollectedAnswers> {
  if (opts.scope?.wizard === 'capability') return collectCapability(opts, opts.scope);
  const collected = await collectSetup(opts);
  // Setup ended: kept progress is for a run that stopped part way, and a finished one starts afresh.
  if (collected.ok) opts.progress?.clear();
  return collected;
}

async function collectSetup(opts: Parameters<typeof collectAnswers>[0]): Promise<CollectedAnswers> {
  let collected: WizardApplyInput | undefined;
  const result = await runWizard({
    registry: opts.registry,
    scripted: false,
    answers: opts.answers,
    ...(opts.scope === undefined
      ? {}
      : { takenSlugs: await takenSlugs(opts.scope.home), ...(await rolesOption(opts.scope.home)) }),
    mnemosyneSpaces: (await opts.mnemosyneSpaces?.()) === true,
    ...(opts.checkKeys === undefined ? {} : { checkKeys: opts.checkKeys }),
    ...(opts.progress === undefined ? {} : { progress: opts.progress }),
    prompter: opts.prompter,
    apply: async (input) => {
      collected = input;
      return { ok: true };
    },
  });
  if (!result.ok) return result;
  if (collected === undefined) return { ok: false, reason: 'Setup ended before the review. Nothing was created.' };
  const { answers, secrets } = collected as WizardApplyInput;
  const plain = withoutSecretMarkers(answers, secrets);
  // The one thing the static plan cannot ask: which number. With the account just typed, held in
  // memory only, the person picks it from what the carrier lists. Nothing is bought here.
  try {
    const calendar = await confirmPrivateCalendar(opts.prompter, plain, secrets);
    if (!calendar.ok) return { ok: false, reason: `${calendar.reason} Nothing was created.` };
    const chosen = await settleCalendar(opts.registry, opts.prompter, calendar.answers, secrets);
    if (!chosen.ok) return { ok: false, reason: `${chosen.reason} Nothing was created.` };
    const booking = await settleBooking(
      opts.registry,
      opts.prompter,
      calendar.answers,
      chosen.secrets,
      String(calendar.answers[SLUG_KEY] ?? ''),
    );
    if (!booking.ok) return { ok: false, reason: `${booking.reason} Nothing was created.` };
    const picked = await pickNumber(opts.registry, opts.prompter, plain, secrets);
    return {
      ok: true,
      answers: picked === undefined ? booking.answers : { ...booking.answers, [PHONE_NUMBER_KEY]: picked },
      secrets: booking.secrets,
      confirmed: true,
    };
  } catch (error) {
    if (error instanceof WizardCancelled) return { ok: false, reason: error.message };
    if (error instanceof NumbersError) return { ok: false, reason: `${error.message} Nothing was created.` };
    throw error;
  }
}

/**
 * The pre-apply action for the number: when the answers ask for a number and name none, asks the
 * carrier (read-only) and has the person choose. Returns the number, or `undefined` when there is
 * nothing to choose (no phone path, a number already named, or a script's first match).
 */
async function pickNumber(
  registry: Registry,
  prompter: WizardPrompter,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
): Promise<string | undefined> {
  const chosen = answers[adapterChoiceKey(NUMBERS_CAPABILITY)];
  const adapter = typeof chosen === 'string' ? registry.get(chosen) : undefined;
  if (adapter === undefined || adapter.capability !== NUMBERS_CAPABILITY) return undefined;
  if (!numberLeftOpen(answers) || answers[PHONE_BUY_KEY] === 'first_match') return undefined;
  const prefix = adapterFieldKey(adapter.id, '');
  // The account's key is given later (PANT-2743): there is nothing to list numbers with yet.
  if (keysLeftForLater(answers, prefix)) return undefined;
  const own: Record<string, Answers[string]> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (key.startsWith(prefix)) own[key.slice(prefix.length)] = value;
  }
  const intent = phoneIntentFrom({ ...answers, [PHONE_BUY_KEY]: 'first_match' }, own);
  if (!intent.ok || intent.intent.number.choice === 'skip') return undefined;
  const settings = ADAPTER_ANSWERS[adapter.id]?.(own);
  // The adapter reads the account from memory: the values typed a moment ago, stored nowhere yet.
  const scope: Scope = {
    id: String(answers[SLUG_KEY] ?? ''),
    displayName: spokenName(String(answers[BRAND_KEY] ?? '')),
    dir: '',
    secrets: {
      get: async (name) => secrets.get(`${prefix}${name}`),
      set: async () => {
        throw new Error('setup has not stored anything yet');
      },
      delete: async () => {
        throw new Error('setup has not stored anything yet');
      },
    },
  };
  const numbers = (await adapter.create(scope, settings?.ok ? settings.settings : {})) as NumbersAdapter & {
    dispose?(): Promise<void>;
  };
  try {
    return await chooseNumberAtTerminal(prompter, numbers, intent.intent.number);
  } finally {
    await numbers.dispose?.();
  }
}

/**
 * Which run the terminal front end serves and its home: `settings wizard` (`capability`) on a
 * receptionist of the home, or `receptionist add` (`add`) of another one to it.
 */
export interface CollectScope {
  wizard: 'capability' | 'add';
  home: HomePath;
}

/** The short names already used in `home`; none when it holds no instance yet or cannot be read. */
async function takenSlugs(home: HomePath): Promise<string[]> {
  if (!isInitialised(home)) return [];
  try {
    return (await listReceptionists(home)).map((row) => row.slug);
  } catch {
    return [];
  }
}

/** The assistants and pairings stored in `home`, so the role steps offer them; none when it cannot be read. */
async function rolesOnFile(home: HomePath): Promise<RolesOnFile | undefined> {
  try {
    return await readRolesOnFile(home);
  } catch {
    return undefined;
  }
}

async function rolesOption(home: HomePath): Promise<{ roles?: RolesOnFile }> {
  const roles = await rolesOnFile(home);
  return roles === undefined ? {} : { roles };
}

/** The answers keys `settings wizard` carries besides the capability's own questions. */
const CAPABILITY_KEY = 'capability';

/**
 * The terminal front end of `settings wizard`: asks for the capability when none was named, then
 * that capability's steps only, with the adapter in use as what Enter keeps. A person confirmed the
 * change at the review, which the returned `confirmed` records.
 */
async function collectCapability(
  opts: {
    registry: Registry;
    prompter: WizardPrompter;
    answers: Answers;
    mnemosyneSpaces?: () => Promise<boolean>;
    checkKeys?: typeof globalThis.fetch;
  },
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
    // Each piece by its name (PANT-2740); the capability id is its technical name.
    const options = choices.map((value) => ({
      value,
      label: value === ANSWERS_SECTION ? "Answering callers' questions" : choiceWords(value).name,
    }));
    const field = {
      name: CAPABILITY_KEY,
      label: 'What to change',
      kind: 'choice' as const,
      required: true,
      choices,
      options,
    };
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
  const sayable = capability === ANSWERS_SECTION ? await sayableEntries(scope.home, slug.slug) : [];
  const scoped = capabilityScope(opts.registry, read.settings.document, capability, sayable, slug.slug);
  if (!scoped.ok) return scoped;
  let collected: WizardApplyInput | undefined;
  const result = await runWizard({
    registry: opts.registry,
    scope: scoped.scope,
    scripted: false,
    answers: rest,
    mnemosyneSpaces: (await opts.mnemosyneSpaces?.()) === true,
    ...(opts.checkKeys === undefined ? {} : { checkKeys: opts.checkKeys }),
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
  let calendar: Awaited<ReturnType<typeof confirmPrivateCalendar>>;
  let chosen: Awaited<ReturnType<typeof settleCalendar>>;
  let booking: Awaited<ReturnType<typeof settleBooking>>;
  try {
    calendar = await confirmPrivateCalendar(opts.prompter, withoutSecretMarkers(answers, secrets), secrets);
    if (!calendar.ok) return { ok: false, reason: `${calendar.reason} Nothing was changed.` };
    chosen = await settleCalendar(opts.registry, opts.prompter, calendar.answers, secrets);
    if (!chosen.ok) return { ok: false, reason: `${chosen.reason} Nothing was changed.` };
    booking = await settleBooking(opts.registry, opts.prompter, calendar.answers, chosen.secrets, slug.slug);
  } catch (error) {
    if (error instanceof WizardCancelled)
      return { ok: false, reason: 'The wizard was cancelled. Nothing was changed.' };
    throw error;
  }
  if (!booking.ok) return { ok: false, reason: `${booking.reason} Nothing was changed.` };
  return {
    ok: true,
    answers: { ...booking.answers, [SLUG_KEY]: slug.slug, [CAPABILITY_KEY]: capability },
    secrets: booking.secrets,
    confirmed: true,
  };
}
