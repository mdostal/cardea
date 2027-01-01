// Applies a finished wizard run (R0.16, R0.5; B6.3, B6.5, B6.16, B6.17): creates the receptionist
// the answers describe and stores its protected values.
//
// Order. Everything is worked out from the answers first, and anything that cannot be stored is
// refused before a file is touched. Then the receptionist is created by the create path of
// core/init.ts: its profile, its settings (the type's, with the recording answer and the chosen
// adapters on top) and their audit rows are written in one transaction in its own file, and the
// registry row commits it. Only then are the protected values written, through the `secrets.local`
// backend into `secrets.env`, and the receptionist is marked ready.
//
// A protected value goes to `secrets.env` and nowhere else: it is never an answer, a setting, an
// audit column, a log line or part of a reason.
//
// Failure. Whatever fails, nothing of this run remains: a failed create removes its own directory
// and, asked to be quiet, writes no `system_audit` row about it; a failure after the registry row
// puts back or deletes exactly the values this run wrote (values that were there before, and other
// receptionists' values, are left) and removes the receptionist with its `system_audit` rows.
//
// A process that dies between the registry row and the last protected value leaves a receptionist
// that is `blocked` with `setup_incomplete`, never `ready`, and a `setup.pending` file naming the
// values that run was creating. The next setup run removes it and those values before it creates
// anything: `init` removes every unfinished one, `receptionist add` the one with its own slug.
//
// A process that dies earlier, inside the create path, is the create path's to recover (core/init.ts,
// B2.11, B2.16): a work directory is removed by the next run; a directory with no registry row is
// adopted when it is complete and removed when it still holds `setup.pending`, both only after the
// adoption checks pass. An adopted receptionist is what the dead run built: this run reports it as
// recovered and writes none of its own settings or protected values.

import { resolve } from 'node:path';
import {
  type AdapterDescriptor,
  type Answers,
  assertSecretValue,
  INSTALL_SCOPE,
  parseSecretKey,
  type Registry,
  Secret,
  type SecretKey,
  secretKey,
} from '@cardea/conversation';
import { BOOKING_GOOGLE_ACCOUNT_FIELD, BOOKING_GOOGLE_ID } from '../adapters/booking/google/index.js';
import { createFlayrAdapter, FLAYR, FLAYR_KEY, FLAYR_PICK } from '../adapters/character/flayr.js';
import { CHARACTER_LOCAL_ID } from '../adapters/character/local.js';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import { ANSWERS_BLOCK, answerRulesOf, changedAnswerRules } from '../answers/rules.js';
import type { Assistant } from '../assistants/model.js';
import { ROLE_WAYS } from '../assistants/role-ways.js';
import { removeAssistant, removePairing, writeAssistant, writeJob, writePairing } from '../assistants/store.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import { defaultCharacterDir } from '../character/default.js';
import { receptionistCharacterId } from '../character/library.js';
import { importCharacterFromFolder } from '../character/store.js';
import { CHARACTER_CAPABILITY } from '../contracts/character.js';
import { SELLER_HANDLING_DEFAULT, SELLER_HANDLINGS } from '../contracts/index.js';
import {
  addProblem,
  createReceptionist,
  discardUnfinished,
  type FaultPoint,
  finishSetup,
  initInstance,
  isInitialised,
  ProcessKilled,
  type ReceptionistInput,
  unfinishedSetups,
} from '../core/init.js';
import type { HomePath } from '../home/resolve.js';
import { buildJoinerKinds, joinerChoices } from '../meetings/joiners.js';
import { blurbField, brandField } from '../operations/ops/fields.js';
import type { InitItem, MadeRole, SetupBy } from '../operations/types.js';
import { MEETING_AUDIO_CHANNELS } from '../recording/paths.js';
import { saveInstallStorage } from '../settings/install.js';
import { researchForTemplate } from '../settings/research.js';
import {
  type AdapterChoice,
  type InvitationsChoice,
  meetingsOf,
  type ScriptedChoices,
  type SettingsDocument,
  TYPE_IDS,
  type TypeId,
} from '../settings/schema.js';
import { osUserName } from '../settings/service.js';
import { parseSlug, type Slug } from '../store/slug.js';
import { ADAPTER_ANSWERS } from './adapter-answers.js';
import { bookingChoice, checkBookingEvent } from './booking-event.js';
import { allowsPrivateCalendar, readCalendarOnce } from './calendar-read.js';
import {
  adapterChoiceKey,
  adapterFieldKey,
  buildWizardPlan,
  localVoiceAdapter,
  NO_ADAPTER,
  type PlanField,
  SECRET_PROVIDED,
  setupAdapters,
} from './plan.js';
import { readRolesOnFile } from './roles-on-file.js';
import { runWizard, type WizardApplyInput, type WizardScope } from './runner.js';
import { sharedCalendar, withSharedAccount } from './shared-account.js';
import {
  ANSWERS_ENABLED_KEY,
  ANSWERS_SECTION,
  type AnswersAsk,
  answeringEnabled,
  answersChange,
} from './steps/answers.js';
import { invitationsFrom, joinsMeetings } from './steps/calendar.js';
import {
  CHARACTER_DEFAULT_MODE,
  CHARACTER_FOLDER_KEY,
  CHARACTER_MODE_KEY,
  characterModeOf,
} from './steps/character.js';
import { contextAskAnswerKey, contextAsksOfAnswers } from './steps/context-asks.js';
import {
  BLURB_KEY,
  BRAND_KEY,
  CALENDAR_CAPABILITY,
  keysLeftForLater,
  LLM_CAPABILITY,
  laterCommand,
  MEMORY_CAPABILITY,
  NUMBERS_CAPABILITY,
  presetOf,
  SECRET_LATER,
  SLUG_KEY,
  TYPE_KEY,
  TYPE_PRESETS,
  VOICE_RUNTIME_CAPABILITY,
} from './steps/core.js';
import {
  NUMBER_CHOICE_FIELD,
  PHONE_BUY_KEY,
  PHONE_NUMBER_KEY,
  type PhoneIntent,
  phoneIntentFrom,
} from './steps/phone.js';
import { LOCAL_VOICE_RULE, LOCAL_VOICE_RULE_VERSION } from './steps/reach.js';
import {
  RECORDING_WORDING_KEY,
  type RecordingChoice,
  recordingFromAnswers,
  recordingWordsAreOwn,
} from './steps/recording.js';
import {
  type AssistantSetup,
  assistantsOf,
  normalizeRoleAnswers,
  pairingOf,
  ROLES_KEY,
  type RoleChoice,
  type RolesOnFile,
  readsInside,
  roleChoiceOf,
  roleChoicesOf,
  roleKey,
  roleWallCrossings,
  wallRefusal,
} from './steps/roles.js';
import { roomSoundFromAnswers } from './steps/room-sound.js';
import { BRAIN_MODEL_KEY, SELLERS_HANDLING_KEY, screeningBlock, sellersHandlingOf } from './steps/screening.js';
import { ALWAYS_OFFER_KEY, SOUND_KEY, soundIsDefault, soundOf } from './steps/sound.js';
import { type StorageWizardChoice, storageFromAnswers } from './steps/storage.js';
import { THINKING_KEY } from './steps/thinking.js';

/** The places apply can fail after the create path's own: tests inject a fault or a kill at one. */
export type ApplyFaultPoint = FaultPoint | 'after-commit' | 'at-secret-write' | 'after-secrets' | 'at-pairing';

/** A hook apply calls at each fault point. A test fault throws at the point it names. */
export interface ApplyFaults {
  /** `field` is set at `at-secret-write` (the answers key of the value) and at `at-pairing` (the role's slug). */
  hit(point: ApplyFaultPoint, field?: string): void | Promise<void>;
}

export interface ApplyContext {
  scripted?: ScriptedChoices;
  home: HomePath;
  /** The adapter registry of this build, from the composition root. */
  registry: Registry;
  /** `init` creates what the instance is missing and its first receptionist; `add` adds a receptionist. */
  mode: 'init' | 'add';
  /** Who runs setup and through which surface, for the audit rows of the choices. */
  by: SetupBy;
  faults?: ApplyFaults;
  /** The OS account recorded with the choices. Test seam; production reads it from the OS. */
  osUser?: () => string;
}

export type ApplyResult =
  | {
      ok: true;
      slug: Slug;
      /** What this run created and what was already there; a plain add reports the receptionist only. */
      created: readonly InitItem[];
      existed: readonly InitItem[];
      /** Present only when the create path adopted what a dead run left behind. */
      recovered?: readonly InitItem[];
      /** What is left to do about the phone path, when this run created a receptionist that answers a number. */
      phone?: PhoneIntent;
      characterWarning?: string;
      /** The calendar a browser run chose: none of it was stored; it waits for a person's approval (D41). */
      calendar?: HeldCalendar;
      /** Every role this run made, the main one first; set when it is more than one, or has named assistants. */
      made?: readonly MadeRole[];
    }
  | { ok: false; reason: string };

/**
 * A calendar chosen away from the terminal (D41): what the run answered about it and the protected values
 * it was given, by answers key. Nothing of it is stored by apply; it becomes one pending approval.
 */
export interface HeldCalendar {
  adapter: string | null;
  answers: Answers;
  secrets: ReadonlyMap<string, Secret>;
}

/** One protected value this run stores: where it goes and the answers key it was asked under. */
export interface PlannedSecret {
  field: string;
  key: SecretKey;
  /** `<adapter id>/<NAME>`, as `setup.pending` lists it. */
  entry: string;
  value: Secret;
}

/** Where the wizard's character comes from: the bundled default or a local folder (PANT-2801). */
type CharacterImport = { from: 'default' } | { from: 'folder'; folder: string };

interface PlannedSetup {
  receptionist: Omit<ReceptionistInput, 'pendingSecrets'>;
  secrets: PlannedSecret[];
  /** Set when a channel that needs a public address was chosen: what the staged actions do after apply. */
  phone?: PhoneIntent;
  /** Install-level storage choice from the wizard. */
  storage: StorageWizardChoice;
  /** The character imported once the receptionist exists: the bundled default or a local folder (PANT-2801). */
  characterImport?: CharacterImport;
  /** Set when the calendar waits for a person's approval instead of being set up by this run. */
  calendar?: HeldCalendar;
  /** The role of this receptionist and who does it (PANT-3336). */
  role: RoleChoice;
  /** The assistants these answers name, stored ones included (PANT-3395). */
  assistants: AssistantSetup[];
}

/** A failed run leaves the registry as it found it, audit included: its own rollback writes no row. */
const QUIET = { quietRollback: true } as const;

const REDACTED = '[redacted]';
/** Shorter values are not searched for: replacing them would garble ordinary words. */
const SCRUB_MIN_LENGTH = 4;

const refused = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Only a person at the prompt allows a calendar on this machine or a private network; a script's yes does not. */
function privateCalendarProblem(answers: Answers, by: Pick<SetupBy, 'via' | 'confirmedVia'> | undefined) {
  if (!allowsPrivateCalendar(answers)) return undefined;
  if (by?.via === 'cli' && by.confirmedVia === 'prompt') return undefined;
  return 'a calendar address on this machine or a private network needs a person to confirm it in an interactive terminal.';
}

/** Whether an answers key is a calendar question: the choice, the chosen adapter's own fields, or invitations. */
export function isCalendarKey(key: string, adapterId: string | undefined): boolean {
  return (
    key === adapterChoiceKey(CALENDAR_CAPABILITY) ||
    key.startsWith('meetings.') ||
    (adapterId !== undefined && key.startsWith(adapterFieldKey(adapterId, '')))
  );
}

/** A person read exactly this and said yes: at the prompt, or by approving this very request (D41). */
const personConfirmed = (by: Pick<SetupBy, 'via' | 'confirmedVia' | 'approved'> | undefined): boolean =>
  by?.via === 'cli' && (by.confirmedVia === 'prompt' || by.approved === true);

/** The protected values planned for one adapter, by the name it gave them. */
const secretsOf = (adapterId: string, secrets: readonly PlannedSecret[]): ReadonlyMap<string, Secret> =>
  new Map(
    secrets
      .filter(({ entry }) => entry.startsWith(`${adapterId}/`))
      .map(({ entry, value }) => [entry.slice(adapterId.length + 1), value]),
  );

/**
 * Reads the calendar a run chose once, before anything is stored, so an address that cannot be read is
 * refused while the person is still there to correct it. Nothing is read when no calendar was chosen.
 */
export async function tryCalendar(
  registry: Registry,
  receptionist: { slug: string; brand: string },
  choice: AdapterChoice | null | undefined,
  secrets: readonly PlannedSecret[],
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (choice === null || choice === undefined) return { ok: true };
  return readCalendarOnce(registry, receptionist, choice, secretsOf(choice.id, secrets));
}

/** What one chosen adapter gets: its settings from its own answers, and the protected values to store. */
function adapterSetup(
  adapter: AdapterDescriptor<string>,
  slug: Slug,
  fields: readonly PlanField[],
  input: WizardApplyInput,
): { ok: true; choice: AdapterChoice; secrets: PlannedSecret[] } | { ok: false; reason: string } {
  const prefix = adapterFieldKey(adapter.id, '');
  const known = new Set(Object.keys(adapter.settingsSchema.shape as Record<string, unknown>));
  const declared = new Set(adapter.secrets.map((spec) => spec.name));
  const translate = ADAPTER_ANSWERS[adapter.id];
  let settings: Record<string, unknown> = {};
  const own: Record<string, Answers[string]> = {};
  const secrets: PlannedSecret[] = [];

  const store = (name: string, field: string, value: Secret): { ok: true } | { ok: false; reason: string } => {
    if (!declared.has(name)) {
      return refused(`${field} is not a protected value ${adapter.id} declares, so it cannot be stored.`);
    }
    let key: SecretKey;
    try {
      // One linked Flayr account per install (S20): its key is the install's, not this receptionist's.
      key = secretKey(adapter.id === FLAYR ? INSTALL_SCOPE : slug, adapter.id, name);
      assertSecretValue(value.reveal());
    } catch {
      // The engine's message is not passed on: the rule is stated here, and never the value.
      return refused(
        `${field} cannot be stored: the value holds a line break, "=", "/" or NUL, or ${adapter.id} is not an id secrets.env can name.`,
      );
    }
    secrets.push({ field, key, entry: `${adapter.id}/${name}`, value });
    return { ok: true };
  };

  for (const field of fields) {
    const name = field.name.slice(prefix.length);
    const answer = input.answers[field.name];
    if (field.kind === 'secret') {
      if (answer !== SECRET_PROVIDED) continue;
      const value = input.secrets.get(field.name);
      if (value === undefined) return refused(`${field.name} is marked as given but no value was handed over.`);
      const stored = store(name, field.name, value);
      if (!stored.ok) return stored;
      continue;
    }
    if (answer === undefined || answer === '') continue;
    own[name] = answer;
    if (translate !== undefined) continue;
    if (!known.has(name)) {
      // Fail closed: an answer with nowhere to go is never dropped silently or stored under a guess.
      return refused(
        `${field.name} is asked by ${adapter.id} but is not one of its settings, and this version of setup cannot store it.`,
      );
    }
    settings[name] = answer;
  }

  if (translate !== undefined) {
    const translated = translate(own);
    if (!translated.ok) return refused(`${adapter.id}: ${translated.reason}`);
    settings = translated.settings;
    for (const copy of translated.copies ?? []) {
      // A value typed for this adapter itself wins over a copy.
      if (secrets.some((secret) => secret.entry === `${adapter.id}/${copy.name}`)) continue;
      // A key left for later is copied when it is given; until then this one is missing too (PANT-2743).
      if (input.answers[copy.from] === SECRET_LATER) continue;
      // A value typed once for another adapter and stored again under this one's own name.
      const typed = input.answers[copy.from] === SECRET_PROVIDED ? input.secrets.get(copy.from) : undefined;
      const value = typed ?? input.held?.get(copy.from);
      if (value === undefined && copy.optional === true) continue;
      if (value === undefined) return refused(`${adapter.id} uses ${copy.from}, which was not given.`);
      const stored = store(copy.name, adapterFieldKey(adapter.id, copy.name), value);
      if (!stored.ok) return stored;
    }
  }

  const parsed = adapter.settingsSchema.safeParse(settings);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(settings)'))];
    return refused(`${adapter.id} does not accept these settings; missing or not valid: ${names.join(', ')}.`);
  }
  return { ok: true, choice: { id: adapter.id, settings: parsed.data as Record<string, unknown> }, secrets };
}

/** Plans with the choices the run offered: `memory.mnemosyne` only where its probe found spaces (PANT-2794). */
function spacesOption(
  input: WizardApplyInput,
  roles?: RolesOnFile,
): { mnemosyneSpaces?: boolean; scripted?: boolean; roles?: RolesOnFile } {
  return {
    ...(roles === undefined ? {} : { roles }),
    ...(input.mnemosyneSpaces === undefined ? {} : { mnemosyneSpaces: input.mnemosyneSpaces }),
    ...(input.scripted === true ? { scripted: true } : {}),
  };
}

/**
 * Works out, from complete answers, what to create. Pure: nothing is read or written. An answer that
 * is not a question of the plan, an incomplete plan or anything that cannot be stored is refused here.
 */
export function planSetup(
  registry: Registry,
  input: WizardApplyInput,
  by?: SetupBy,
  roles?: RolesOnFile,
): ({ ok: true } & PlannedSetup) | { ok: false; reason: string } {
  const normalized = normalizeRoleAnswers(input.answers);
  if (!normalized.ok) return refused(normalized.reason);
  const { answers } = normalized;
  const preset = presetOf(answers);
  const plan = buildWizardPlan(registry, preset, answers, undefined, spacesOption(input, roles));
  if (plan.next !== null) return refused(`the step ${plan.next.id} is not answered.`);
  const fields = plan.steps.flatMap((step) => step.fields);
  const asked = new Set(fields.map((field) => field.name));
  const stray = Object.keys(answers).find((key) => answers[key] !== undefined && !asked.has(key));
  if (stray !== undefined) return refused(`${stray} is not a question of this setup; remove it.`);

  const unconfirmed = privateCalendarProblem(answers, by);
  if (unconfirmed !== undefined) return refused(unconfirmed);

  const slug = parseSlug(String(answers[SLUG_KEY] ?? ''));
  if (!slug.ok) return refused(slug.reason);
  const brand = brandField.safeParse(answers[BRAND_KEY]);
  const blurb = blurbField.safeParse(answers[BLURB_KEY] ?? '');
  if (!brand.success || !blurb.success) return refused('the brand or the blurb is not usable.');
  const type = TYPE_IDS.find((id) => id === answers[TYPE_KEY]);
  if (type === undefined) return refused(`${TYPE_KEY} must be one of: ${TYPE_IDS.join(', ')}.`);

  // The role (PANT-3336, D108): its audience and knowledge are protected (D41). Public knowledge for people outside
  // may come from anywhere; an inside role or an internal level is taken from a person at the terminal only. Over
  // the API and MCP, receptionist.add with one waits for a person's approval, whose summary names it.
  const role = roleChoiceOf(answers, roles);
  const assistants = assistantsOf(answers, roles);
  if (readsInside(role) && !personConfirmed(by)) {
    return refused(
      `a role for the team, or one that reads an internal knowledge level, is confirmed at the terminal: run cardea setup there, or cardea roles assign ${slug.slug} and cardea settings set ${slug.slug} knowledge.levels afterwards.`,
    );
  }

  if (assistants.some((assistant) => assistant.ownWords) && by?.via !== 'cli') {
    return refused(
      `an assistant's manner in your own words is confirmed at the terminal: choose a ready-made manner here and run cardea assistants set afterwards.`,
    );
  }

  let recording: RecordingChoice | undefined;
  if (preset.records) {
    recording = recordingFromAnswers(answers);
    if (recording === undefined) return refused('the recording question is not answered.');
    // Words callers hear, like the other recording settings (D41): over the API and MCP they wait for a person.
    if (recordingWordsAreOwn(answers) && by?.via !== 'cli')
      return refused(
        `your own words for a recorded call are confirmed by a person: choose short or long for ${RECORDING_WORDING_KEY} here and change it afterwards.`,
      );
  }

  const roomSound = roomSoundFromAnswers(answers);
  if (!roomSound.ok) return refused(roomSound.reason);

  const modelAnswer = answers[BRAIN_MODEL_KEY];
  const brainModel = typeof modelAnswer === 'string' ? modelAnswer.trim() : '';
  const enableBrain = brainModel !== '' && brainModel !== 'off';
  if (enableBrain && !(by?.via === 'cli' && by.confirmedVia === 'prompt')) {
    return refused(
      'A person must confirm brain.model at the terminal. Leave it blank and use cardea settings set afterwards.',
    );
  }
  const way = ROLE_WAYS[role.template];
  let screening: Record<string, unknown>;
  try {
    screening = screeningBlock(answers, brand.data, way);
  } catch (error) {
    return refused(`the screening answers are not usable: ${text(error)}.`);
  }

  // How it sounds (PANT-3007): the defaults store nothing; any other answer is a protected persona change (D41),
  // taken from the terminal only. Over the API and MCP, receptionist.add with one waits for a person's approval.
  const sound = soundOf(answers);
  if (!sound.ok) return refused(sound.reason);
  if (!soundIsDefault(answers) && by?.via !== 'cli') {
    return refused(
      `how it sounds is confirmed at the terminal: leave ${SOUND_KEY} and ${ALWAYS_OFFER_KEY} out here and run cardea settings set ${slug.slug} persona.fillers false (or chattiness, persona.offers.add) afterwards.`,
    );
  }

  // Sellers and would-be partners (PANT-3540): heard out by default, which stores nothing; another way is the
  // protected `sellers.handling` (D41), taken from the terminal only.
  const sellersHandling = sellersHandlingOf(answers);
  if (sellersHandling === undefined)
    return refused(`${SELLERS_HANDLING_KEY} must be one of ${SELLER_HANDLINGS.join(', ')}.`);
  if (sellersHandling !== SELLER_HANDLING_DEFAULT && by?.via !== 'cli') {
    return refused(
      `what to do with sellers is confirmed at the terminal: leave ${SELLERS_HANDLING_KEY} out here and run cardea settings set ${slug.slug} ${SELLERS_HANDLING_KEY} ${sellersHandling} afterwards.`,
    );
  }

  // Asking for context first (PANT-2946): no line stores nothing; any line is the protected `context_asks` block (D41),
  // taken from the terminal only. Over the API and MCP, receptionist.add with one waits for a person's approval.
  const contextAsks = contextAsksOfAnswers(answers);
  if (!contextAsks.ok) return refused(contextAsks.reason);
  if (Object.keys(contextAsks.asks).length > 0 && by?.via !== 'cli') {
    return refused(
      `the context-first ask lines are confirmed at the terminal: leave them out here and run cardea settings set ${slug.slug} ${contextAskAnswerKey('opening')} "<your line>" (and the other context_asks lines) afterwards.`,
    );
  }

  const adapters: Record<string, AdapterChoice | null> = {};
  const secrets: PlannedSecret[] = [];
  let needsPublicAddress = false;
  let numberAnswers: Answers | undefined;
  // A calendar, and what counts as an invitation, are protected (D41): chosen away from the terminal they
  // are checked here but not stored; they wait, link included, as one approval for a person at the terminal.
  const calendarChoice = asked.has(adapterChoiceKey(CALENDAR_CAPABILITY))
    ? answers[adapterChoiceKey(CALENDAR_CAPABILITY)]
    : undefined;
  const holdsCalendar =
    by?.via !== 'cli' &&
    ((calendarChoice !== undefined && calendarChoice !== NO_ADAPTER) || invitationsFrom(answers) !== undefined);
  let calendar: HeldCalendar | undefined;
  for (const ask of preset.asks) {
    const registered = setupAdapters(registry, ask.capability);
    // A capability with no adapter in this build was not asked about; its preset value stands.
    if (registered.length === 0) continue;
    // A capability the plan did not ask about was skipped with its choice: built-in memory, else none.
    const key = adapterChoiceKey(ask.capability);
    const chosen = asked.has(key) ? answers[key] : ask.capability === MEMORY_CAPABILITY ? 'memory.builtin' : NO_ADAPTER;
    if (chosen === NO_ADAPTER && !ask.required) {
      adapters[ask.capability] = null;
      continue;
    }
    const adapter = registered.find((candidate) => candidate.id === chosen);
    if (adapter === undefined) return refused(`${adapterChoiceKey(ask.capability)} names no adapter of this version.`);
    // Cal.com booking on this run's Cal.com calendar takes the calendar's account (PANT-3165): a held key waits (D41).
    const shares = sharedCalendar(adapter.id, answers) !== undefined;
    const own = shares
      ? adapter.wizardSteps.flatMap((step) =>
          step.fields.map((field) => ({ ...field, name: adapterFieldKey(adapter.id, field.name) })),
        )
      : fields.filter((field) => field.name.startsWith(adapterFieldKey(adapter.id, '')));
    const setup = adapterSetup(
      adapter,
      slug.slug,
      own,
      shares ? { ...input, ...withSharedAccount(answers, input.secrets, holdsCalendar) } : input,
    );
    if (!setup.ok) return setup;
    if (ask.capability === CALENDAR_CAPABILITY && holdsCalendar) {
      adapters[ask.capability] = null;
      calendar = { adapter: adapter.id, answers: {}, secrets: new Map() };
      continue;
    }
    adapters[ask.capability] = setup.choice;
    secrets.push(...setup.secrets);
    if ((adapter.routes?.length ?? 0) > 0) needsPublicAddress = true;
    if (ask.capability === NUMBERS_CAPABILITY && own.some((field) => field.name.endsWith(`.${NUMBER_CHOICE_FIELD}`))) {
      const prefix = adapterFieldKey(adapter.id, '');
      numberAnswers = Object.fromEntries(
        own
          .filter((field) => field.kind !== 'secret')
          .map((field) => [field.name.slice(prefix.length), answers[field.name]]),
      );
      // With the account's key left for later no number could be listed to pick from, and none is
      // bought unseen: the number is chosen once the key is given (PANT-2743).
      const open = answers[PHONE_NUMBER_KEY] === undefined || answers[PHONE_NUMBER_KEY] === '';
      if (keysLeftForLater(answers, prefix) && open && answers[PHONE_BUY_KEY] !== 'first_match') {
        numberAnswers = { ...numberAnswers, [NUMBER_CHOICE_FIELD]: 'skip' };
      }
    }
  }

  if (
    (answers['adapters.channel'] === 'channel.phone-signalwire') !==
    (answers['adapters.numbers'] === 'numbers.signalwire')
  )
    return refused('Choose SignalWire for both calls and numbers.');
  if ((answers['adapters.channel'] === 'channel.phone-telnyx') !== (answers['adapters.numbers'] === 'numbers.telnyx'))
    return refused('Choose Telnyx for both calls and numbers.');
  if (
    (answers['adapters.channel'] === 'channel.phone-bandwidth') !==
    (answers['adapters.numbers'] === 'numbers.bandwidth')
  )
    return refused('Choose Bandwidth for both calls and numbers.');
  if ((answers['adapters.channel'] === 'channel.phone-sinch') !== (answers['adapters.numbers'] === 'numbers.sinch'))
    return refused('Choose Sinch for both calls and numbers.');
  if ((answers['adapters.channel'] === 'channel.phone-plivo') !== (answers['adapters.numbers'] === 'numbers.plivo'))
    return refused('Choose Plivo for both calls and numbers.');
  if ((answers['adapters.channel'] === 'channel.phone-sip') !== (answers['adapters.numbers'] === 'numbers.sip-trunk'))
    return refused('Choose a SIP trunk for both calls and numbers.');
  if (answers[CHARACTER_MODE_KEY] === FLAYR) {
    if (by?.via !== 'cli' || by.confirmedVia !== 'prompt')
      return refused('Choose your Flayr face in the interactive terminal.');
    const adapter = registry.get(FLAYR);
    if (!adapter) return refused('Flayr is unavailable.');
    const setup = adapterSetup(
      adapter,
      slug.slug,
      fields.filter((field) => field.name.startsWith(adapterFieldKey(FLAYR, ''))),
      input,
    );
    if (!setup.ok) return setup;
    secrets.push(...setup.secrets);
  }

  // A receptionist that joins meetings gets the default character unless the operator chose none
  // (PANT-2801). A character is imported at the terminal only (D41), like the Flayr one above.
  let characterImport: CharacterImport | undefined;
  const characterMode = characterModeOf(answers, !holdsCalendar && joinsMeetings(answers));
  if (characterMode === CHARACTER_DEFAULT_MODE || characterMode === 'folder') {
    if (by?.via !== 'cli') {
      return refused(
        `a character is imported at the terminal: leave ${CHARACTER_MODE_KEY} out here and run cardea character import ${slug.slug} --default afterwards.`,
      );
    }
    const folder = answers[CHARACTER_FOLDER_KEY];
    if (characterMode === 'folder' && (typeof folder !== 'string' || folder.trim() === '')) {
      return refused(`${CHARACTER_FOLDER_KEY} names no folder.`);
    }
    characterImport =
      characterMode === 'folder' && typeof folder === 'string' ? { from: 'folder', folder } : { from: 'default' };
  }

  // Browser voice beside another active runtime: its settings are held in a rule block and its key
  // under its own adapter id, so `voice_runtime` stays the phone's runtime (the documented fallback).
  const rules: Record<string, Record<string, unknown>> = { screening };
  if (answeringEnabled(answers)) {
    if (!(by?.via === 'cli' && by.confirmedVia === 'prompt')) {
      return refused(
        `${ANSWERS_ENABLED_KEY} lets callers hear your public knowledge, so a person confirms it at the terminal: leave it off here and run cardea settings rules set ${slug.slug} answers afterwards.`,
      );
    }
    rules[ANSWERS_BLOCK] = changedAnswerRules(undefined, answersChange(answers));
  }
  const localVoice = localVoiceAdapter(registry, answers);
  if (localVoice !== undefined) {
    const own = fields.filter((field) => field.name.startsWith(adapterFieldKey(localVoice.id, '')));
    const setup = adapterSetup(localVoice, slug.slug, own, input);
    if (!setup.ok) return setup;
    secrets.push(...setup.secrets);
    rules[LOCAL_VOICE_RULE] = {
      version: LOCAL_VOICE_RULE_VERSION,
      enabled: true,
      adapter: setup.choice.id,
      settings: setup.choice.settings,
    };
  }

  // A channel the carrier calls needs a number and a public address: what to do about both is
  // checked now, so a run that could not finish refuses before anything is created.
  let phone: PhoneIntent | undefined;
  if (needsPublicAddress) {
    const intent = phoneIntentFrom(answers, numberAnswers ?? {});
    if (!intent.ok) return refused(intent.reason);
    phone = intent.intent;
  }

  const invitations = holdsCalendar ? undefined : invitationsFrom(answers);
  if (invitations?.hearing === 'stt.google') {
    const copy = meetingKey(slug.slug, input);
    if (!copy) return refused('Google listening needs your Google model key. Set it first or choose captions.');
    secrets.push(copy);
  }
  if (holdsCalendar) {
    const adapterId = calendar?.adapter ?? undefined;
    const own = fields.filter((field) => isCalendarKey(field.name, adapterId));
    calendar = {
      adapter: calendar?.adapter ?? null,
      // Only the marker of a protected value is an answer; the value itself waits apart, never in the request.
      answers: Object.fromEntries(
        own
          .filter((field) => field.kind !== 'secret' && answers[field.name] !== undefined)
          .map((field) => [field.name, answers[field.name] as Answers[string]]),
      ),
      secrets: new Map(
        own.flatMap((field) => {
          const value = field.kind === 'secret' ? input.secrets.get(field.name) : undefined;
          return value !== undefined && answers[field.name] === SECRET_PROVIDED ? [[field.name, value] as const] : [];
        }),
      ),
    };
  }
  const storage = storageFromAnswers(answers);
  return {
    ok: true,
    receptionist: {
      slug: slug.slug,
      brand: brand.data,
      blurb: blurb.data,
      type: type as TypeId,
      choices: {
        ...(enableBrain ? { brainModel } : {}),
        ...(answers[THINKING_KEY] === 'quick' || brainModel === 'off' ? { quickOnly: true } : {}),
        booking: bookingChoice(answers),
        ...(recording ? { recording } : {}),
        adapters,
        ...(invitations ? { invitations } : {}),
        rules,
        room_sound: roomSound.choice,
        ...(sound.choice.fillers === undefined && sound.choice.offers.length === 0
          ? {}
          : {
              persona: {
                ...(sound.choice.fillers === undefined ? {} : { fillers: sound.choice.fillers }),
                ...(sound.choice.offers.length === 0 ? {} : { offers: sound.choice.offers }),
              },
            }),
        ...(sound.choice.chattiness === undefined ? {} : { chattiness: sound.choice.chattiness }),
        ...(Object.keys(contextAsks.asks).length === 0 ? {} : { contextAsks: contextAsks.asks }),
        ...(sellersHandling === SELLER_HANDLING_DEFAULT ? {} : { sellers: { handling: sellersHandling } }),
        role: {
          audience: role.audience,
          ...(role.knowledge === undefined ? {} : { knowledge: role.knowledge }),
          ...(way === undefined ? {} : { way: { purpose: way.purpose, playbook: way.playbook } }),
          // No research question in setup (PANT-3342): each role takes its template's research defaults.
          research: researchForTemplate(role.template),
        },
      },
    },
    role,
    assistants,
    secrets,
    storage,
    ...(phone === undefined ? {} : { phone }),
    ...(characterImport === undefined ? {} : { characterImport }),
    ...(calendar === undefined ? {} : { calendar }),
  };
}

/** The answers every role of a run shares: the model, recording, how it sounds, and who the assistants are. */
const SHARED_ANSWERS =
  /^(assistant\.|adapters\.llm$|llm\.|where\.models$|recording\.|room_sound\.|brain\.mode$|persona\.sound$|type$|brand$)/;

/**
 * The input of one role besides the main one (PANT-3395): the same business, assistants, model and recording
 * choice under its own short name, with its own knowledge and assistants. The phone, the calendar and the
 * other tools stay with the main role. Every default is filled as a scripted run fills it.
 */
async function extraRoleInput(
  registry: Registry,
  main: WizardApplyInput,
  role: RoleChoice,
  onFile: RolesOnFile,
): Promise<{ ok: true; input: WizardApplyInput } | { ok: false; reason: string }> {
  const shared = Object.entries(main.answers).filter(([key]) => SHARED_ANSWERS.test(key));
  const usesModel = String(main.answers[adapterChoiceKey(LLM_CAPABILITY)] ?? NO_ADAPTER) !== NO_ADAPTER;
  const secrets = new Map([...main.secrets].filter(([key]) => key.startsWith('llm.')));
  const answers: Record<string, Answers[string]> = {
    ...Object.fromEntries(shared.filter(([key, value]) => value !== SECRET_PROVIDED || !secrets.has(key))),
    [SLUG_KEY]: role.slug,
    [BLURB_KEY]: role.title,
    [ROLES_KEY]: role.template,
    ...Object.fromEntries(
      (['knowledge', 'assistants', 'usual'] as const).flatMap((part) => {
        const key = roleKey(role.template, part);
        return main.answers[key] === undefined ? [] : [[key, main.answers[key]]];
      }),
    ),
    // The answers this role was given while the main one was asked, whatever it would start with alone.
    [roleKey(role.template, 'assistants')]: main.answers[roleKey(role.template, 'assistants')] ?? '',
    'model.skip': !usesModel,
    'phone.skip': true,
    'where.skip': true,
    'integrations.skip': true,
    [`${CHARACTER_CAPABILITY}.skip`]: true,
  };
  let input: WizardApplyInput | undefined;
  const run = await runWizard({
    registry,
    scripted: true,
    keysLater: true,
    answers,
    secrets,
    roles: onFile,
    ...(main.mnemosyneSpaces === undefined ? {} : { mnemosyneSpaces: main.mnemosyneSpaces }),
    apply: async (complete) => {
      input = complete;
      return { ok: true };
    },
  });
  if (!run.ok) return refused(`the ${role.title} role: ${run.reason}`);
  if (input === undefined) return refused(`the ${role.title} role is not answered.`);
  return { ok: true, input };
}

/** One receptionist of a run while it is applied: its plan, its input and what was written for it. */
interface Part {
  planned: PlannedSetup;
  input: WizardApplyInput;
  committed: boolean;
}

/** The commands that give the keys these answers leave for later, each once. */
const keyCommandsOf = (answers: Answers, slug: string): string[] => [
  ...new Set(
    Object.entries(answers)
      .filter(([, value]) => value === SECRET_LATER)
      .map(([key]) => laterCommand(slug, key.slice(0, key.indexOf('.')))),
  ),
];

/** Whether a role is stored with a pairing: not for one that answers under its own name for people outside. */
const writesPairing = (role: RoleChoice): boolean =>
  role.audience !== 'outside' || role.assistant !== role.slug || role.allowed.length > 0;

/**
 * Creates what complete answers describe: the main receptionist and every other role of the run, then their
 * protected values, assistants and pairings. All of them become ready together at the end. On any failure
 * nothing of this run remains and the reason names the step that failed. See the file comment.
 */
export async function applyWizard(ctx: ApplyContext, given: WizardApplyInput): Promise<ApplyResult> {
  const { home, faults } = ctx;
  // The assistants and pairings stored now: the pairing step offers them and the wall is checked against them.
  let onFile: RolesOnFile;
  try {
    onFile = await readRolesOnFile(home);
  } catch (error) {
    return refused(`reading the assistants and roles failed: ${text(error)} Nothing was created.`);
  }
  const normalized = normalizeRoleAnswers(given.answers);
  if (!normalized.ok) return refused(`${normalized.reason} Nothing was created.`);
  const input: WizardApplyInput = { ...given, answers: normalized.answers };
  const planned = planSetup(ctx.registry, input, ctx.by, onFile);
  if (!planned.ok) return refused(`${planned.reason} Nothing was created.`);
  const { slug } = planned.receptionist;
  const roles = roleChoicesOf(input.answers, onFile);

  // The other roles of the run, each planned in full before anything is written.
  const extras: Part[] = [];
  for (const role of roles.slice(1)) {
    const own = await extraRoleInput(ctx.registry, input, role, onFile);
    if (!own.ok) return refused(`${own.reason} Nothing was created.`.replace(/( Nothing was created\.)+$/, '$1'));
    const plan = planSetup(ctx.registry, own.input, ctx.by, onFile);
    if (!plan.ok) return refused(`the ${role.title} role: ${plan.reason} Nothing was created.`);
    const taken = isInitialised(home) ? await addProblem(home, plan.receptionist.slug) : undefined;
    if (taken !== undefined) return refused(`the ${role.title} role: ${taken} Nothing was created.`);
    extras.push({ planned: plan, input: own.input, committed: false });
  }
  const main: Part = { planned, input, committed: false };
  const parts = [main, ...extras];
  const allSecrets = parts.flatMap((part) => part.planned.secrets);
  // Only `secrets.env` is read and written here: a value in the environment is not this run's to keep or undo.
  const backend = createLocalSecretBackend({ home, env: {} });

  /** No value this run handles ever leaves in a reason, whatever message an error carries. */
  const scrub = (message: string): string => {
    let out = message;
    for (const { value } of allSecrets) {
      const plain = value.reveal();
      if (plain.length >= SCRUB_MIN_LENGTH) out = out.split(plain).join(REDACTED);
    }
    return out;
  };

  if (input.answers['adapters.booking'] && ctx.by.via !== 'cli' && input.answers['booking.event_type'] !== undefined)
    return refused('Set up booking at the terminal.');
  // A calendar key held for approval is not used to list the booking events (D41).
  const event = await checkBookingEvent(
    ctx.registry,
    input.answers,
    input.secrets,
    slug,
    undefined,
    ctx.by.via !== 'cli',
  );
  if (!event.ok) return refused(event.reason);
  // A held calendar is read when it is approved, never before: nothing of it is used until then.
  const tried = await tryCalendar(
    ctx.registry,
    planned.receptionist,
    planned.receptionist.choices?.adapters?.[CALENDAR_CAPABILITY],
    planned.secrets,
  );
  if (!tried.ok) return refused(`${tried.reason} Nothing was created.`);

  // The pairings (PANT-3336): a role for people outside that answers under its own name is what a receptionist has
  // without a stored pairing, so nothing is written for it. Any other pairing is written before anything is marked
  // ready, and one that puts an assistant on both sides of the wall is taken only from a person (D41).
  const wall = wallRefusal(roleWallCrossings(input.answers, onFile));
  if (wall !== undefined && !personConfirmed(ctx.by)) {
    return refused(`${wall} A person confirms this at the terminal; --yes does not apply (D41). Nothing was created.`);
  }
  /** The assistants this run stores; one that is already stored under its name stays as it is. */
  const newAssistants = planned.assistants.filter((assistant) => !assistant.stored);
  const staged =
    allSecrets.length > 0 ||
    ctx.scripted !== undefined ||
    extras.length > 0 ||
    newAssistants.length > 0 ||
    roles.some(writesPairing);
  /** The assistants this run has written, each with what was stored under its slug before. */
  const storedAssistants: { slug: string; was: Assistant | undefined }[] = [];
  const paired: string[] = [];

  let stage = 'removing an unfinished setup';
  /** The values this run has written, each with what `secrets.env` held under its name before. */
  const written: { secret: PlannedSecret; before: string | undefined }[] = [];
  try {
    const own = new Set<string>(parts.map((part) => part.planned.receptionist.slug));
    for (const left of await unfinishedSetups(home)) {
      if (ctx.mode === 'add' && !own.has(left.slug)) continue;
      for (const entry of left.secrets) await backend.remove(parseSecretKey(`${left.slug}/${entry}`));
      await discardUnfinished(home, left.slug);
    }

    stage = 'reading secrets.env';
    const before = new Map<PlannedSecret, string | undefined>();
    for (const secret of allSecrets) before.set(secret, await backend.read(secret.key));

    const receptionistOf = (part: Part): ReceptionistInput => ({
      ...part.planned.receptionist,
      choices: {
        ...part.planned.receptionist.choices,
        ...(ctx.scripted && part === main ? { scripted: ctx.scripted } : {}),
        by: {
          actor: ctx.by.actor,
          surface: ctx.by.via,
          osUser: (ctx.osUser ?? osUserName)(),
          ...(ctx.by.confirmedVia ? { confirmedVia: ctx.by.confirmedVia } : {}),
        },
      },
      // Only the values that are new are named: one that was there before is put back, never deleted.
      ...(staged
        ? { pendingSecrets: part.planned.secrets.filter((s) => before.get(s) === undefined).map((s) => s.entry) }
        : {}),
    });

    let characterWarning: string | undefined;
    stage = 'creating the receptionist';
    let created: readonly InitItem[] = ['receptionist'];
    let existed: readonly InitItem[] = [];
    if (ctx.mode === 'init') {
      const made = await initInstance(home, receptionistOf(main), faults, QUIET);
      if (!made.ok) return made;
      ({ created, existed } = made);
      // A receptionist that was already there is left exactly as it is: no setting and no value is written.
      if (existed.includes('receptionist')) return { ok: true, slug, created, existed };
      // So is one adopted from a dead run: it keeps the settings it was built with.
      if (made.recovered !== undefined) return { ok: true, slug, created, existed, recovered: made.recovered };
    } else {
      const made = await createReceptionist(home, receptionistOf(main), faults, QUIET);
      if (!made.ok) return made;
      if (made.recovered) return { ok: true, slug, created: [], existed, recovered: ['receptionist'] };
    }
    main.committed = staged;
    for (const part of extras) {
      stage = `creating the ${part.planned.role.title} role`;
      const made = await createReceptionist(home, receptionistOf(part), faults, QUIET);
      if (!made.ok) throw new Error(made.reason);
      // Adopted from a dead run, not made by this one: it holds that run's answers, so this run stops.
      if (made.recovered)
        throw new Error(`${part.planned.receptionist.slug} was left by an earlier setup; run it again`);
      part.committed = true;
    }

    if (staged) {
      await faults?.hit('after-commit');
      for (const secret of allSecrets) {
        stage = `storing the protected value ${secret.field}`;
        await faults?.hit('at-secret-write', secret.field);
        await backend.write(secret.key, secret.value.reveal());
        written.push({ secret, before: before.get(secret) });
      }
      await faults?.hit('after-secrets');
      if (input.answers[CHARACTER_MODE_KEY] === FLAYR) {
        stage = 'importing the Flayr face';
        const key = input.secrets.get(adapterFieldKey(FLAYR, FLAYR_KEY));
        if (!key) throw new Error('Missing Flayr key.');
        const prepared = await createFlayrAdapter(key).prepareFolder({
          [FLAYR_PICK]: input.answers[adapterFieldKey(FLAYR, FLAYR_PICK)],
        });
        try {
          characterWarning = prepared.warning;
          const result = importCharacterFromFolder(home, slug, prepared.folder, {
            adapter: FLAYR,
            source: prepared.source,
          });
          if (!result.ok) {
            throw new Error(
              `Invalid Flayr character: ${result.errors.map((e) => `${e.file}: ${e.message}`).join('; ')}`,
            );
          }
        } finally {
          await prepared.cleanup?.();
        }
      }
    }

    if (planned.characterImport !== undefined) {
      const fromDefault = planned.characterImport.from === 'default';
      stage = fromDefault ? 'importing the default face' : 'importing the face folder';
      const folder =
        planned.characterImport.from === 'folder' ? resolve(planned.characterImport.folder) : defaultCharacterDir();
      const result = importCharacterFromFolder(home, slug, folder, {
        adapter: fromDefault ? 'default' : CHARACTER_LOCAL_ID,
        source: fromDefault ? 'default' : folder,
      });
      if (!result.ok) {
        throw new Error(`Invalid character: ${result.errors.map((e) => `${e.file}: ${e.message}`).join('; ')}`);
      }
    }

    // The character chosen in this run is installed on the main receptionist; the assistant that usually answers it
    // wears it, look and voice, or nobody would ever see or hear the choice.
    const dressed = planned.characterImport !== undefined || input.answers[CHARACTER_MODE_KEY] === FLAYR;
    for (const assistant of newAssistants) {
      const existing = onFile.assistants.find((a) => a.slug === assistant.slug && !a.derived);
      stage = `storing the assistant ${assistant.slug}`;
      await writeAssistant(home, {
        ...(existing ?? {}),
        slug: assistant.slug,
        name: assistant.name,
        personality: assistant.personality,
        character:
          assistant.character ??
          (dressed && assistant.slug === roles[0]?.assistant ? receptionistCharacterId(home, slug) : null),
      });
      storedAssistants.push({ slug: assistant.slug, was: existing });
    }
    for (const role of roles.filter(writesPairing)) {
      stage = `pairing ${role.slug} with the assistant ${role.assistant}`;
      await faults?.hit('at-pairing', role.slug);
      await writePairing(home, pairingOf(role));
      paired.push(role.slug);
    }
    // What each one does, for the name the operator sees (PANT-3519). Answers that name no role leave it out. It is
    // only a label: a failure leaves the usual name to the short name's ending and does not undo the setup.
    if (input.answers[ROLES_KEY] !== undefined) {
      for (const role of roles) await writeJob(home, role.slug, role.template).catch(() => undefined);
    }

    stage = 'storing the install storage choice';
    await saveInstallStorage(home, planned.storage, {
      surface: ctx.by.via,
      osUser: (ctx.osUser ?? osUserName)(),
    });

    if (staged) {
      stage = 'marking the receptionist ready';
      await finishSetup(home, ...parts.map((part) => part.planned.receptionist.slug));
    }
    const nameOf = (one: string) =>
      planned.assistants.find((a) => a.slug === one)?.name ?? onFile.assistants.find((a) => a.slug === one)?.name;
    const made = roles.map(
      (role, index): MadeRole => ({
        slug: parts[index]?.planned.receptionist.slug ?? slug,
        role: role.title,
        assistants: [role.assistant, ...role.allowed].flatMap((one) => nameOf(one) ?? []),
        keyCommands: keyCommandsOf(parts[index]?.input.answers ?? {}, role.slug),
      }),
    );
    return {
      ok: true,
      slug,
      created,
      existed,
      ...(characterWarning ? { characterWarning } : {}),
      ...(planned.phone === undefined ? {} : { phone: planned.phone }),
      ...(planned.calendar === undefined ? {} : { calendar: planned.calendar }),
      ...(made.length > 1 || roles.some(writesPairing) ? { made } : {}),
    };
  } catch (error) {
    // A kill is not a failure to clean up after: the process is gone. The next run removes what is left.
    if (error instanceof ProcessKilled) throw error;
    const left: string[] = [];
    for (const { secret, before } of written.reverse()) {
      try {
        if (before === undefined) await backend.remove(secret.key);
        else await backend.write(secret.key, before);
      } catch {
        left.push(secret.field);
      }
    }
    for (const role of paired) {
      try {
        await removePairing(home, role);
      } catch {
        left.push(`the pairing of ${role}`);
      }
    }
    for (const { slug: assistant, was } of storedAssistants.reverse()) {
      try {
        if (was === undefined) await removeAssistant(home, assistant);
        else await writeAssistant(home, was);
      } catch {
        left.push(`the assistant ${assistant}`);
      }
    }
    for (const part of parts.filter((one) => one.committed).reverse()) {
      try {
        await discardUnfinished(home, part.planned.receptionist.slug);
      } catch {
        left.push(`the receptionist ${part.planned.receptionist.slug}`);
      }
    }
    const outcome =
      left.length === 0
        ? 'No receptionist was created: what this run made was removed, and protected values that were there before were left as they were.'
        : `The rollback could not remove: ${left.join(', ')}. Run the same command again to finish removing it.`;
    return refused(`${stage} failed (${scrub(text(error))}). ${outcome}`);
  }
}

/** The answers a caller may not hold a protected value in: only the marker that one is held. */
export function withoutSecretMarkers(answers: Answers, secrets: ReadonlyMap<string, Secret>): Answers {
  return Object.fromEntries(Object.entries(answers).filter(([key]) => !secrets.has(key)));
}

// One capability of an existing receptionist (B6.8). The plan holds that capability's steps only, so
// an answer for another capability is refused as not a question of this wizard; the protected values
// are written first, then the adapter choice goes through the settings service in one transaction
// with one audit row, under its confirmation rule (B5.15). When the change is refused or fails, the
// values this run wrote are put back as they were, and nothing else was touched.

/**
 * What the type of a receptionist lets the wizard reconfigure: the capabilities it asks about that
 * have an adapter, and, at level `responding`, what it answers callers.
 */
export function reconfigurable(registry: Registry, document: SettingsDocument): string[] {
  const preset = TYPE_PRESETS.find((candidate) => candidate.id === document.type) ?? presetOf({});
  const capabilities = preset.asks
    .filter((ask) => setupAdapters(registry, ask.capability).length > 0)
    .map((ask) => ask.capability);
  return document.level === 'responding' ? [...capabilities, ANSWERS_SECTION] : capabilities;
}

/** The concierge account the receptionist's `booking.google` books in, when it is stored (PANT-3220). */
function conciergeAccountOf(document: SettingsDocument): string | undefined {
  const booking = document.adapters[BOOKING_CAPABILITY];
  if (booking?.id !== BOOKING_GOOGLE_ID) return undefined;
  const account = booking.settings?.[BOOKING_GOOGLE_ACCOUNT_FIELD];
  return typeof account === 'string' && account !== '' ? account : undefined;
}

/**
 * The scope of a run on `capability` of a receptionist with these settings: its type's question for
 * that capability, with the adapter in use as what Enter keeps. Refused for a capability its type
 * does not ask about or no adapter serves (the `secrets` one among them).
 */
export function capabilityScope(
  registry: Registry,
  document: SettingsDocument,
  capability: string,
  sayable: AnswersAsk['sayable'] = [],
  /** The receptionist's short name: the calendar step proposes its plus address (PANT-3220). */
  slug?: string,
): { ok: true; scope: WizardScope } | { ok: false; reason: string } {
  const choices = reconfigurable(registry, document);
  if (!choices.includes(capability)) {
    const named = /^[a-z][a-z_]{0,31}$/.test(capability) ? capability : 'that';
    return refused(`${named} cannot be reconfigured by the wizard; choose one of: ${choices.join(', ')}.`);
  }
  const preset = TYPE_PRESETS.find((candidate) => candidate.id === document.type) ?? presetOf({});
  if (capability === ANSWERS_SECTION) {
    const answers = { sayable, rules: answerRulesOf(document.response_rules) };
    return { ok: true, scope: { preset: { ...preset, level: document.level, asks: [], answers }, capability } };
  }
  const ask = preset.asks.find((candidate) => candidate.capability === capability);
  if (ask === undefined) return refused(`${capability} cannot be reconfigured by the wizard.`);
  const current = document.adapters[capability] ?? null;
  const keep = current === null ? (ask.required ? ask.default : NO_ADAPTER) : current.id;
  const { default: _, ...rest } = ask;
  const canRecord = joinerChoices(document, buildJoinerKinds).some((choice) =>
    MEETING_AUDIO_CHANNELS.includes(choice.id),
  );
  const account = conciergeAccountOf(document);
  const invitations =
    capability === CALENDAR_CAPABILITY
      ? {
          invitations: {
            ...meetingsOf(document),
            canRecord,
            ...(slug === undefined ? {} : { slug }),
            ...(account === undefined ? {} : { account }),
          },
        }
      : {};
  // The other adapters in use, so a choice that cannot run beside one of them is refused.
  const llm = document.adapters[LLM_CAPABILITY];
  const model = llm?.settings?.model;
  const inUse = Object.fromEntries(
    Object.entries(document.adapters).map(([name, choice]) => [name, choice === null ? null : choice.id]),
  );
  return {
    ok: true,
    scope: {
      preset: {
        ...preset,
        asks: [keep === undefined ? rest : { ...rest, default: keep }],
        ...invitations,
        current: inUse,
        ...(capability === VOICE_RUNTIME_CAPABILITY && llm && typeof model === 'string'
          ? { storedModel: { [`${llm.id}.model`]: model } }
          : {}),
      },
      capability,
    },
  };
}

/**
 * The stored values these answers ask to copy from another adapter of the same receptionist: a yes to
 * "copy the model key" given after the model was set up. One that is not stored is left out. A key saved once
 * for the whole install counts, as it does when an adapter runs.
 */
export async function heldForCopies(
  slug: Slug,
  capability: string,
  answers: Answers,
  read: (key: SecretKey) => Promise<string | undefined>,
): Promise<ReadonlyMap<string, Secret>> {
  const held = new Map<string, Secret>();
  const stored = async (adapterId: string, name: string) =>
    (await read(secretKey(slug, adapterId, name))) ?? (await read(secretKey(INSTALL_SCOPE, adapterId, name)));
  if (capability === CALENDAR_CAPABILITY && answers['meetings.hearing'] === 'stt.google') {
    const key = await stored('llm.google', 'API_KEY');
    if (key) held.set('llm.google.API_KEY', Secret.of(key));
  }
  const chosen = String(answers[adapterChoiceKey(capability)] ?? '');
  const prefix = adapterFieldKey(chosen, '');
  const own = Object.fromEntries(
    Object.entries(answers)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]),
  );
  const translated = ADAPTER_ANSWERS[chosen]?.(own);
  for (const { from } of (translated?.ok && translated.copies) || []) {
    const at = from.lastIndexOf('.');
    const value = await stored(from.slice(0, at), from.slice(at + 1));
    if (value !== undefined) held.set(from, Secret.of(value));
  }
  return held;
}

function meetingKey(slug: Slug, input: WizardApplyInput): PlannedSecret | undefined {
  const field = 'llm.google.API_KEY';
  const value = input.secrets.get(field) ?? input.held?.get(field);
  if (value)
    return {
      field: 'meetings.hearing',
      key: secretKey(slug, 'stt.google', 'API_KEY'),
      entry: 'stt.google/API_KEY',
      value,
    };
}

/** Works out, from complete answers of one capability's steps, the adapter choice and the values to store. Pure. */
export function planCapability(
  registry: Registry,
  scope: WizardScope,
  slug: Slug,
  input: WizardApplyInput,
  by?: Pick<SetupBy, 'via' | 'confirmedVia'>,
):
  | { ok: true; choice: AdapterChoice | null; secrets: PlannedSecret[]; invitations?: InvitationsChoice }
  | { ok: false; reason: string } {
  const { answers } = input;
  const { capability, preset } = scope;
  const plan = buildWizardPlan(registry, preset, answers, capability, spacesOption(input));
  if (plan.next !== null) return refused(`the step ${plan.next.id} is not answered.`);
  const fields = plan.steps.flatMap((step) => step.fields);
  const asked = new Set(fields.map((field) => field.name));
  const stray = Object.keys(answers).find((key) => answers[key] !== undefined && !asked.has(key));
  if (stray !== undefined) {
    return refused(`${stray} is not a question of this wizard, which reconfigures ${capability} only; remove it.`);
  }
  const chosen = answers[adapterChoiceKey(capability)];
  const required = preset.asks.find((ask) => ask.capability === capability)?.required ?? true;
  if (chosen === NO_ADAPTER && !required) return { ok: true, choice: null, secrets: [] };
  const adapter = setupAdapters(registry, capability).find((candidate) => candidate.id === chosen);
  if (adapter === undefined) return refused(`${adapterChoiceKey(capability)} names no adapter of this version.`);
  const own = fields.filter((field) => field.name.startsWith(adapterFieldKey(adapter.id, '')));
  const setup = adapterSetup(adapter, slug, own, input);
  if (!setup.ok) return setup;
  const unconfirmed = privateCalendarProblem(answers, by);
  if (unconfirmed !== undefined) return refused(unconfirmed);
  const invitations = invitationsFrom(answers);
  if (invitations?.hearing === 'stt.google') {
    const copy = meetingKey(slug, input);
    if (!copy) return refused('Google listening needs your Google model key. Set it first or choose captions.');
    setup.secrets.push(copy);
  }
  return invitations === undefined ? setup : { ...setup, invitations };
}
