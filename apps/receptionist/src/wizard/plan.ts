import { ADDRESS_STEP, ADDRESS_URL_STEP } from './steps/operator-address.js';
// The wizard's plan builder (R0.16, B6.1). It is pure: given the adapter registry, a type preset and
// the answers so far, it says which steps apply, in order, and which one still needs an answer. The
// result is plain data, so the runner, the operations and a later graphical front end work from the
// same plan; nothing here reads a terminal, a file or the store.
//
// Answers are one flat document. Core fields use their own names (`slug`, `recording.audio_default`),
// an adapter choice is `adapters.<capability>` and an adapter's own field is `<adapter id>.<field>`;
// the adapter's `when` and `check` still see their fields under the names the adapter gave them.

import type { AdapterDescriptor, Answers, Registry, WizardField, WizardStep } from '@cardea/conversation';
import { TELNYX_TRANSFER } from '../adapters/channel/phone-telnyx/protocol.js';
import { FLAYR } from '../adapters/character/flayr.js';
import { plannedRefusal } from '../adapters/planned.js';
import { carrierPriceLine, PRICES_AS_OF } from '../adapters/prices.js';
import { STACK_ASK_ORDER, stackPiece } from '../adapters/stack.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import { channelKindOf } from '../channels/kind.js';
import { CHARACTER_CAPABILITY } from '../contracts/character.js';
import { joinsByLinkOnly } from '../meetings/joiners.js';
import { keyMayWait } from '../phone/carrier-keys.js';
import { MEETING_AUDIO_CHANNELS } from '../recording/paths.js';
import { ADAPTER_FIELD_DEFAULTS, ADAPTER_SILENT_FIELDS, suggestedSpeech } from './adapter-defaults.js';
import { bookingStep, googleBookingStep } from './booking-event.js';
import { choiceWords } from './choice-words.js';
import { guideStepId, withGuide } from './guide.js';
import { homeCountry } from './number-format.js';
import { type ChoiceOption, choiceOptions, labelChoices, optionLabel, pickedOf, plannedOptions } from './options.js';
import { sharedCalendar } from './shared-account.js';
import { ACCOUNTS_SECTION, type AccountsAsk, accountsStep } from './steps/accounts.js';
import { ANSWERS_SECTION, type AnswersAsk, answeringEnabled, answersRulesStep, answersStep } from './steps/answers.js';
import {
  answersMeetings,
  asksMeetings,
  hasAddressStep,
  type InvitationsAsk,
  invitationsStep,
  inviteAddressStep,
  joinMeetingsStep,
  openingLineStep,
  proposedInviteAddress,
} from './steps/calendar.js';
import {
  CHARACTER_FOLDER_STEP,
  CHARACTER_MODE_KEY,
  characterReviewNote,
  characterStep,
  wantsCharacterFolder,
} from './steps/character.js';
import { CONTEXT_ASKS_NOW_STEP, CONTEXT_ASKS_STEP, writesContextAsksNow } from './steps/context-asks.js';
import {
  APPLY_STEP,
  ASKED_LATER,
  BRAND_KEY,
  CALENDAR_CAPABILITY,
  CHANNEL_CAPABILITY,
  choiceHeader,
  identityStep,
  LLM_CAPABILITY,
  laterCommand,
  MEMORY_CAPABILITY,
  NUMBERS_CAPABILITY,
  REVIEW_STEP,
  SECRET_AT_APPROVAL,
  SECRET_LATER,
  SECRET_PROVIDED,
  SETUP_CHOICES,
  type SetupChoice,
  setupGroup,
  TYPE_STEP,
  VERIFY_STEP,
  VOICE_RUNTIME_CAPABILITY,
} from './steps/core.js';
import { integrationsStep, moreIntegrationsStep, showsMore, ticked } from './steps/integrations.js';
import { oneModelQuestion } from './steps/model-choice.js';
import { existingNumbersStep, NUMBER_CHOICE_FIELD, PUBLIC_ADDRESS_STEP, phoneNumberStep } from './steps/phone.js';
import {
  LOCAL_VOICE_ADAPTER,
  legacyTwilio,
  PHONE_PATH_ADAPTERS,
  reachesByBrowserVoice,
  reachesByPhone,
  reachStep,
} from './steps/reach.js';
import { MEETING_RECORDING_STEP, MEETING_RECORDING_UNSUPPORTED_NOTE, recordingStep } from './steps/recording.js';
import { assistantSteps, ROLES_SECTION_TITLE, type RolesOnFile, roleNotes, roleSteps, rolesOf } from './steps/roles.js';
import { ROOM_SOUND_STEP } from './steps/room-sound.js';
import { BRAIN_MODEL_KEY, forwardTargetStep, SCREENING_STEP, screeningWithBrain } from './steps/screening.js';
import { soundStep } from './steps/sound.js';
import {
  choiceConflict,
  choosesEachPiece,
  copyConflict,
  isStackPiece,
  pieceHome,
  recommendedFor,
  runtimeRunConflict,
  STACK_RECOMMENDED_KEY,
  STORAGE_PIECE,
  safetyRunConflict,
  stackHeader,
  stackRows,
  withCurrent,
} from './steps/stack.js';
import { needsStorageFolder, STORAGE_ADAPTER_CHOICES, STORAGE_FOLDER_STEP, STORAGE_STEP } from './steps/storage.js';
import { quieted, TALK_FIRST_STEP, talksFirst } from './steps/talk-first.js';
import { thinkingStep } from './steps/thinking.js';
import { modelSteps, preferLocalModel, setsUpHostedModel, whereSteps } from './steps/where.js';

/** One value of an answers document. */
export type AnswerValue = Answers[string];

/**
 * A field as the application's wizard asks it: the engine's field plus what only the application's
 * own steps use. An adapter's field carries none of the extras.
 */
export interface PlanField extends Omit<WizardField, 'kind'> {
  /**
   * `multi` is a set of tick boxes (PANT-3395): any number of `choices`, answered as their ids in one
   * comma-separated text, '' for none. Only the application's own steps use it.
   */
  kind: WizardField['kind'] | 'multi';
  help?: string;
  /** Taken when nothing else is given: Enter at the prompt, or a scripted run that leaves the field out. */
  default?: string | boolean;
  /**
   * Preselected at the prompt and in the browser, ahead of `default`. A scripted run never takes it: it takes
   * the default, or the field must be answered.
   */
  suggested?: string | boolean;
  /**
   * The field of the same step that `suggested` is made from. A front end that shows both at once asks
   * for the suggestion again when that answer changes, and fills this field while the person has not
   * changed it; the terminal asks the two in order, so the suggestion is ready when this one is asked.
   */
  suggestedFrom?: string;
  /**
   * The field of the same step whose answer decides this one's choices or default. A front end that asks
   * one field at a time reads the step again before asking this one.
   */
  dependsOn?: string;
  /** Words a `multi` or `choice` field also takes from an answers document, besides its choices. */
  accepts?: readonly string[];
  /** Never asked at the prompt; it takes its default unless an answers document sets it. */
  silent?: boolean;
  /** How the two answers of a `boolean` field read at the prompt. */
  labels?: { yes: string; no: string };
  /** A `boolean` field a front end may draw as one checkbox, as in a checklist (PANT-3161). */
  display?: 'checkbox';
  /**
   * How each of a `choice` field's choices reads, in their order (PANT-2740): a plain label, what it
   * is for and its cost and speed. The choice itself stays the raw id, shown only on request.
   */
  options?: ChoiceOption[];
  /**
   * Set on a required key that may be given after setup: the capability whose
   * `cardea settings wizard <slug> <capability>` run takes it. A carrier key may wait in every run
   * (PANT-2743), and until it is given the receptionist answers no phone calls; any other key may wait
   * during setup (PANT-3163), and until it is given that capability goes unused.
   */
  later?: string;
}

/** A step the application defines itself (identity, type, recording, review, apply, verify). */
export interface CoreWizardStep extends Omit<WizardStep, 'fields'> {
  fields: readonly PlanField[];
  grid?: StepGrid;
}

/**
 * A step whose fields read best as one table (PANT-3395): one row per role, one tick per assistant and
 * which of them is the usual one. `pick` and `usual` name fields of the step; a front end without tables
 * asks the fields one by one.
 */
export interface StepGrid {
  rows: { label: string; pick: string; usual: string }[];
}

/**
 * One piece of the stack as "How it is built" lists it (D75): what it is set to or will be, the
 * recommended adapter, and whether the piece took the recommendation, was chosen (in `from`, when a
 * section other than the stack asked it) or was skipped with that section.
 */
export interface StackRow {
  group: string;
  capability: string;
  label: string;
  adapter: string | null;
  recommended: string | null;
  state: 'recommended' | 'chosen' | 'skipped';
  from?: string;
  /** What the adapter is known to cost and how fast it is. */
  note?: string;
  /** The adapter and the recommended one as the operator reads them ("not set" when skipped, "None", "Not needed"). */
  adapterLabel: string;
  recommendedLabel: string;
}

/** One step of a built plan: data only, with every field under its key in the answers document. */
export interface PlanStep {
  skipField?: string;
  choiceIndex?: number;
  id: string;
  title: string;
  help?: string;
  fields: PlanField[];
  /** The stack, on the "How it is built" step only. */
  stack?: StackRow[];
  /** Set on a step a front end may draw as one table. */
  grid?: StepGrid;
  /**
   * Where the step stands in its section (PANT-3161): "Phone · step 3 of 9". Counts the steps
   * the section shows with these answers; a step answered without a question is not counted.
   */
  section?: SectionProgress;
}

/** One step's place in its section: the section's title, this step's number and how many it shows. */
export interface SectionProgress {
  title: string;
  step: number;
  of: number;
}

/** A step's title with where it stands in its section, as the terminal shows it. */
export function progressTitle(step: Pick<PlanStep, 'title' | 'section'>): string {
  const section = step.section;
  if (section === undefined) return step.title;
  const lead = `${section.title} · step ${section.step} of ${section.of}`;
  return step.title === section.title ? lead : `${lead} · ${step.title}`;
}

/** Whether a step is shown: one whose every question is answered silently is not (runner.ts does the same). */
const shownStep = (step: PlanStep): boolean =>
  step.fields.length === 0 || !step.fields.every((field) => field.silent === true && field.default !== undefined);

/** Numbers the shown steps of one section, its title on each. */
function numberSection(steps: readonly ResolvedStep[], title: string): void {
  const shown = steps.filter((step) => shownStep(step.view));
  shown.forEach((step, index) => {
    step.view.section = { title, step: index + 1, of: shown.length };
  });
}

/** One capability a receptionist type asks about during setup. */
export interface CapabilityAsk {
  capability: string;
  /** The adapter taken when the operator presses Enter. Ignored when it is not registered. */
  default?: string;
  /** A required capability has no "none" choice. */
  required: boolean;
}

/**
 * What the plan needs to know of a receptionist type. The settings model (f5-settings-model) owns
 * the full preset; this is the part setup reads.
 */
export interface TypePreset {
  id: string;
  title: string;
  level: 'basic' | 'responding';
  /** The capabilities asked about, in the order they are asked. */
  asks: readonly CapabilityAsk[];
  /** A type that takes calls records them or not by an explicit choice (B6.19). */
  records: boolean;
  /** What the answering step lists and keeps, for a receptionist that exists. */
  answers?: AnswersAsk;
  /** What the accounts step keeps, for an existing `internal-call-centre` receptionist. */
  accounts?: AccountsAsk;
  /** Which events are invitations now, for a receptionist that exists. */
  invitations?: InvitationsAsk;
  /**
   * The adapters a receptionist that exists uses now, by capability (null for none): what a settings
   * run checks a new choice against, so an incompatible pair is refused there too.
   */
  current?: Readonly<Record<string, string | null>>;
  /** Only the model name is needed to check a runtime-only change. */
  storedModel?: Answers;
}

export interface WizardPlan {
  /** Every step that applies to these answers, in order. */
  steps: PlanStep[];
  /** The first step that still needs an answer, or `null` when the answers are complete. */
  next: PlanStep | null;
  /** The capabilities the type asks about that no adapter serves; each is one line and skipped. */
  unavailable: string[];
  /** Notes shown on the review page (for example why meeting audio recording was not asked). */
  notes?: string[];
}

/** The adapter choice that means "no adapter for this capability". */
export const NO_ADAPTER = 'none';

/** Offered only where a Mnemosyne server with install spaces answers (PANT-2794). */
const MEMORY_MNEMOSYNE = 'memory.mnemosyne';

export type { ChoiceOption };
export { laterCommand, SECRET_AT_APPROVAL, SECRET_LATER, SECRET_PROVIDED };

/** Every registered adapter's name by its id, as the review shows an adapter (PANT-2742). */
export function adapterTitles(registry: Registry): Map<string, string> {
  return new Map(
    registry.capabilities.flatMap((capability) =>
      registry.byCapability(capability).map((adapter) => [adapter.id, adapter.title] as const),
    ),
  );
}

/** The key of the adapter choice of one capability. */
export function adapterChoiceKey(capability: string): string {
  return `adapters.${capability}`;
}

/** The key of one adapter field in the answers document. */
export function adapterFieldKey(adapterId: string, field: string): string {
  return `${adapterId}.${field}`;
}

interface ResolvedStep {
  view: PlanStep;
  check?: (answers: Answers) => string | undefined;
}

function coreStep(step: CoreWizardStep): ResolvedStep {
  const view: PlanStep = { id: step.id, title: step.title, fields: step.fields.map((field) => ({ ...field })) };
  if (step.help !== undefined) view.help = step.help;
  if (step.grid !== undefined) view.grid = { rows: step.grid.rows.map((row) => ({ ...row })) };
  return step.check === undefined ? { view } : { view, check: (answers) => step.check?.(answers) };
}

/** The answers one adapter sees: its own fields, under the names it gave them. */
function adapterAnswers(adapterId: string, answers: Answers): Answers {
  const prefix = `${adapterId}.`;
  const own: Record<string, AnswerValue> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (key.startsWith(prefix)) own[key.slice(prefix.length)] = value;
  }
  return own;
}

/**
 * An adapter's answers with the suggestion of a field not answered yet (PANT-3460): the steps that follow the
 * speech provider are chosen as Enter would answer it.
 */
function withSuggestions(adapterId: string, own: Answers, answers: Answers): Answers {
  const speech = suggestedSpeech(adapterId, 'stt_provider', answers);
  return speech === undefined || own.stt_provider !== undefined ? own : { ...own, stt_provider: speech };
}

function adapterStep(
  adapter: AdapterDescriptor<string>,
  step: WizardStep,
  current?: TypePreset['current'],
  setup = false,
  answers: Answers = {},
): ResolvedStep {
  // During setup every required key may wait (PANT-3163); a settings run on one piece is where it is given.
  const mayWait = setup || keyMayWait(adapter);
  // An optional key its step insists on (a key, or a yes to copy one) may wait in the browser setup too.
  const insisted = setup && step.check !== undefined;
  const view: PlanStep = {
    id: adapterFieldKey(adapter.id, step.id),
    title: step.title,
    fields: step.fields.map((field) => {
      const copy: PlanField = {
        name: adapterFieldKey(adapter.id, field.name),
        label: field.label,
        kind: field.kind,
        required: field.required,
      };
      if (field.choices !== undefined) copy.choices = [...field.choices];
      const preset =
        suggestedSpeech(adapter.id, field.name, answers) ?? ADAPTER_FIELD_DEFAULTS[adapter.id]?.[field.name];
      if (preset !== undefined && field.kind !== 'secret') copy.default = preset;
      if (ADAPTER_SILENT_FIELDS[adapter.id]?.includes(field.name)) copy.silent = true;
      if (field.kind === 'secret' && (field.required || insisted) && mayWait) copy.later = adapter.capability;
      return copy;
    }),
  };
  // The step that asks for the account's keys carries the adapter's guide (PANT-3360).
  const help = step.id === guideStepId(adapter) ? withGuide(step.help, adapter) : step.help;
  if (help !== undefined) view.help = help;
  // A stack piece that copies another piece's key is refused while that piece, chosen in this run,
  // uses another adapter. A settings run on one piece leaves the stored ones to apply, which names a
  // key that is not there.
  const names = step.fields.map((field) => field.name);
  const copies = isStackPiece(adapter.capability);
  // A model whose latest safety run with the chosen voice runtime went over budget is refused (PANT-2786).
  const namesModel =
    adapter.capability === LLM_CAPABILITY && names.some((name) => name === 'model' || name === 'model_other');
  // A voice runtime that is offered only after a pass of the safety run names its own model (PANT-2922, D82).
  const namesRuntimeModel = adapter.capability === VOICE_RUNTIME_CAPABILITY && names.some((name) => name === 'model');
  if (step.check === undefined && !copies && !namesModel && !namesRuntimeModel) return { view };
  return {
    view,
    check: (answers) => {
      const own = adapterAnswers(adapter.id, answers);
      const problem = step.check?.(own);
      if (problem !== undefined) return problem;
      if (namesModel) {
        const unsafe = safetyRunConflict(adapter.id, withCurrent(answers, current));
        if (unsafe !== undefined) return unsafe;
      }
      if (namesRuntimeModel) {
        const unproven = runtimeRunConflict(adapter.id, withCurrent(answers, current));
        if (unproven !== undefined) return unproven;
      }
      return copies ? copyConflict(adapter.id, own, answers, names) : undefined;
    },
  };
}

/** The adapters setup offers for `capability`. Meeting-only joiners and text channels (connected via `channels.connect`) are excluded. */
export function setupAdapters(registry: Registry, capability: string): readonly AdapterDescriptor<string>[] {
  return registry
    .byCapability(capability)
    .filter((adapter) => !joinsByLinkOnly(adapter.id) && channelKindOf(adapter) !== 'message');
}

const offeredIds = (adapters: readonly AdapterDescriptor<string>[]) => adapters.map((adapter) => adapter.id);

/**
 * The booking choice names the calendar just chosen, and the booking service of the same name when
 * there is one (PANT-2746, f39: five simulated personas looked for their calendar on this screen).
 */
export function calendarForBooking(answers: Answers, bookingIds: readonly string[]): string | undefined {
  const calendar = answers[`adapters.${CALENDAR_CAPABILITY}`];
  if (typeof calendar !== 'string' || !calendar.startsWith(`${CALENDAR_CAPABILITY}.`)) return undefined;
  const name = optionLabel(`adapters.${CALENDAR_CAPABILITY}`, calendar);
  const same = `${BOOKING_CAPABILITY}.${calendar.slice(CALENDAR_CAPABILITY.length + 1)}`;
  return bookingIds.includes(same)
    ? `Your calendar is ${name}. To book on it too, choose ${optionLabel(`adapters.${BOOKING_CAPABILITY}`, same)} here.`
    : `Your calendar is ${name}; it only shows when you are busy and cannot book. To book, choose one of these services, or None.`;
}

function choiceStep(
  ask: CapabilityAsk,
  adapters: readonly AdapterDescriptor<string>[],
  /**
   * The adapter of this capability that belongs to the phone path, and whether the phone path was
   * chosen. Where the build has that adapter, the "how people reach it" answer decides the choice:
   * it is not asked again, and a script may still set it.
   */
  reach?: { adapter: string; chosen: boolean },
  /** Set where the question is left for `settings wizard`: its default stands unless a script answers. */
  later = false,
  /** Optional extra help line prepended to the adapter list. */
  extraHelp?: string,
  /** Set for a piece "How it is built" asks: what Enter takes, and whether it is asked at all. */
  stack?: { default: string | undefined; silent: boolean },
  /** The answers so far, which mark the recommended adapter; and a settings run's stored adapters. */
  context: { answers: Answers; storedModel?: Answers; current?: TypePreset['current'] } = { answers: {} },
): ResolvedStep {
  const ids: string[] = adapters.map((adapter) => adapter.id);
  const words = choiceWords(ask.capability);
  const field: PlanField = {
    name: adapterChoiceKey(ask.capability),
    label: words.known ? words.name : `Adapter for ${ask.capability}`,
    kind: 'choice',
    required: true,
    choices: ask.required ? ids : [...ids, NO_ADAPTER],
  };
  const decided = reach !== undefined && ids.includes(reach.adapter);
  if (decided && reach.chosen) field.default = reach.adapter;
  else if (ask.default !== undefined && ids.includes(ask.default)) field.default = ask.default;
  else if (!ask.required) field.default = NO_ADAPTER;
  // Not asked when the phone path was chosen, or when the phone path's adapter is all there is to
  // choose from: the answer to "how people reach it" already said it.
  if (
    decided &&
    field.default !== undefined &&
    (reach.chosen ||
      ids.filter(
        (id) =>
          id !== 'numbers.signalwire' &&
          id !== 'channel.phone-signalwire' &&
          id !== 'numbers.telnyx' &&
          id !== 'channel.phone-telnyx' &&
          id !== 'numbers.bandwidth' &&
          id !== 'channel.phone-bandwidth' &&
          id !== 'numbers.sinch' &&
          id !== 'channel.phone-sinch' &&
          id !== 'numbers.plivo' &&
          id !== 'channel.phone-plivo' &&
          id !== 'numbers.sip-trunk' &&
          id !== 'channel.phone-sip',
      ).length === 1)
  )
    field.silent = true;
  if (later && field.default !== undefined) field.silent = true;
  if (stack !== undefined) {
    if (stack.default !== undefined) field.default = stack.default;
    if (stack.silent && field.default !== undefined) field.silent = true;
    else delete field.silent;
  }
  const piece = isStackPiece(ask.capability);
  const key = adapterChoiceKey(ask.capability);
  // What the piece is for, the recommended one with why, and that an optional piece may stay unset
  // (PANT-2702, f08, f09, f11, f17). Each option then reads by its label, what it is for, and its cost
  // and speed; the ids are shown only on request (PANT-2740).
  const recommended = piece ? recommendedFor(ask.capability, context.answers) : null;
  const marked = recommended !== null && ids.includes(recommended) ? recommended : null;
  if (
    ask.capability === LLM_CAPABILITY &&
    field.default === NO_ADAPTER &&
    marked !== null &&
    setsUpHostedModel(context.answers)
  )
    field.suggested = marked;
  // The planned adapters of the capability follow the built ones, greyed and never a choice (PANT-3021).
  field.options = [...choiceOptions(field, marked), ...plannedOptions(ask.capability)];
  const why = stackPiece(ask.capability)?.recommended === recommended ? stackPiece(ask.capability)?.why : undefined;
  const none = optionLabel(field.name, NO_ADAPTER);
  // A runtime whose safety run has not passed is listed as unsafe, with why, and refused when chosen (PANT-2922).
  const unsafe =
    ask.capability === VOICE_RUNTIME_CAPABILITY
      ? ids.flatMap((id) => {
          // The full reason names the runtime and the command to run; the lead stays in plain words.
          return runtimeRunConflict(id, withCurrent(context.answers, context.current)) === undefined
            ? []
            : [
                `${optionLabel(field.name, id)} is marked unsafe and cannot be chosen until it has passed the conversation safety run.`,
              ];
        })
      : [];
  const lead = [
    ...(words.purpose === '' ? [] : [words.purpose]),
    ...(marked !== null
      ? [`Not sure? ${optionLabel(field.name, marked)} is recommended${why === undefined ? '.' : `: ${why}`}`]
      : []),
    // Not for the model: without one the receptionist cannot hold a conversation (PANT-3162, walkthrough #2).
    ...(ask.required || !words.known || ask.capability === LLM_CAPABILITY
      ? []
      : [`Optional: leave it on ${none} if you do not need it.`]),
    ...unsafe,
    ...(extraHelp ? [extraHelp] : []),
  ];
  return {
    view: {
      id: key,
      title: words.known ? `Choose the ${words.name.toLowerCase()}` : `Choose the ${ask.capability} adapter`,
      help: lead.join('\n'),
      fields: [field],
    },
    // An incompatible pair is refused naming the reason; the answer before it stands.
    ...(piece
      ? {
          check: (answers: Answers) =>
            choiceConflict(
              ask.capability,
              answers[key],
              withCurrent({ ...context.storedModel, ...answers }, context.current),
            ),
        }
      : {}),
  };
}

interface StepGroup {
  choices: ResolvedStep[];
  adapterSteps: ResolvedStep[];
}

/**
 * The order the phone path's own steps are asked in, whatever order the type lists the capabilities:
 * the voice runtime, then the carrier account and the number, then the channel, whose step refers
 * to the account already entered.
 */
const REACH_STEP_ORDER: readonly string[] = [VOICE_RUNTIME_CAPABILITY, NUMBERS_CAPABILITY, CHANNEL_CAPABILITY];

/**
 * The local voice adapter whose own steps the "browser voice" answer adds, or `undefined` when browser
 * voice was not chosen, this build has no such adapter, or it is already the chosen voice runtime (its
 * steps are then asked as that choice's own, once).
 */
export function localVoiceAdapter(registry: Registry, answers: Answers): AdapterDescriptor<string> | undefined {
  if (!reachesByBrowserVoice(answers)) return undefined;
  if (answers[adapterChoiceKey(VOICE_RUNTIME_CAPABILITY)] === LOCAL_VOICE_ADAPTER) return undefined;
  return registry.byCapability(VOICE_RUNTIME_CAPABILITY).find((adapter) => adapter.id === LOCAL_VOICE_ADAPTER);
}

/**
 * What Enter takes for a piece "How it is built" asks: the type's own default (its memory), else the
 * recommended adapter, else none. A required piece with neither has no default and must be answered.
 */
function stackDefault(
  ask: CapabilityAsk,
  adapters: readonly AdapterDescriptor<string>[],
  answers: Answers,
): string | undefined {
  const ids: string[] = adapters.map((adapter) => adapter.id);
  if (ask.default !== undefined && ids.includes(ask.default)) return ask.default;
  const recommended = recommendedFor(ask.capability, answers);
  if (recommended !== null && ids.includes(recommended)) return recommended;
  return ask.required ? undefined : NO_ADAPTER;
}

/** Where backups and recordings are kept: asked on "choose each piece", the recommended place otherwise. */
function storageStep(answers: Answers): CoreWizardStep {
  const silent = !choosesEachPiece(answers);
  const recommended = recommendedFor(STORAGE_PIECE, answers);
  return {
    ...STORAGE_STEP,
    fields: STORAGE_STEP.fields.map((field) => ({
      ...field,
      options: choiceOptions(field, recommended),
      ...(silent ? { silent: true } : {}),
    })),
  };
}

export interface WizardPlanOptions {
  /** Browser settings filters the full plan to one capability. */
  readonly settings?: boolean;
  /**
   * True when a Mnemosyne server with install spaces answers on this machine: `memory.mnemosyne` is
   * then suggested first (M6-08). Otherwise it is not offered at all, because the adapter needs
   * spaces for every call (PANT-2794); a receptionist that already uses it still sees it.
   */
  readonly mnemosyneSpaces?: boolean;
  /** The short names (slugs) of the receptionists that exist: the suggested short name avoids them. */
  readonly takenSlugs?: readonly string[];
  /**
   * A scripted run (an answers file, flags with --yes). It never opts into a phone line by accepting
   * defaults, and may leave out what only a person at the terminal may change on a receptionist that
   * exists, such as the address invitations are sent to (D41, PANT-3220): that is kept as stored, so
   * the run is never stopped for an answer it could not use.
   */
  readonly scripted?: boolean;
  /**
   * The assistants and pairings stored in this install (PANT-3336): what "one for all roles" suggests and what
   * a wall-crossing pairing is found against. Left out, nothing is stored yet.
   */
  readonly roles?: RolesOnFile;
}

function resolve(
  registry: Registry,
  preset: TypePreset,
  answers: Answers,
  only?: string,
  opts?: WizardPlanOptions,
): { steps: ResolvedStep[]; unavailable: string[]; notes: string[] } {
  const emptyGroup = (): StepGroup => ({ choices: [], adapterSteps: [] });
  const groups: Record<SetupChoice, StepGroup> = {
    model: emptyGroup(),
    phone: emptyGroup(),
    where: emptyGroup(),
    integrations: emptyGroup(),
    [CHARACTER_CAPABILITY]: emptyGroup(),
  };
  const settings = only !== undefined || opts?.settings === true;
  const reach = groups.phone;
  /** The pieces "How it is built" asks, by capability: each choice followed by its adapter's steps. */
  const stack = emptyGroup();
  const stackSteps = new Map<string, ResolvedStep[]>();
  const skipped = (id: SetupChoice) => only === undefined && answers[`${id}.skip`] === true;
  const reachSteps = new Map<string, ResolvedStep[]>();
  const unavailable: string[] = [];
  const notes: string[] = [];
  const byPhone = !skipped('phone') && reachesByPhone(answers);
  // D71. Existing answer files predate reach.carrier and name only Twilio's fields.
  const hasPlivo = registry.get('numbers.plivo') !== undefined && registry.get('channel.phone-plivo') !== undefined;
  const carrierDefault = hasPlivo && !legacyTwilio(answers) ? 'plivo' : 'twilio';
  const carriers = ['plivo', 'twilio'];
  if (registry.get('numbers.signalwire') && registry.get('channel.phone-signalwire')) carriers.push('signalwire');
  if (registry.get('numbers.telnyx') && registry.get('channel.phone-telnyx')) carriers.push('telnyx');
  if (registry.get('numbers.bandwidth') && registry.get('channel.phone-bandwidth')) carriers.push('bandwidth');
  if (registry.get('numbers.sinch') && registry.get('channel.phone-sinch')) carriers.push('sinch');
  if (registry.get('numbers.sip-trunk') && registry.get('channel.phone-sip')) carriers.push('sip-trunk');
  const phonePath: Readonly<Record<string, string>> =
    answers['reach.carrier'] === 'sip-trunk'
      ? { channel: 'channel.phone-sip', numbers: 'numbers.sip-trunk', voice_runtime: 'voice_runtime.livekit' }
      : answers['reach.carrier'] === 'signalwire' ||
          answers['reach.carrier'] === 'telnyx' ||
          answers['reach.carrier'] === 'bandwidth' ||
          answers['reach.carrier'] === 'sinch'
        ? {
            ...PHONE_PATH_ADAPTERS,
            channel: `channel.phone-${answers['reach.carrier']}`,
            numbers: `numbers.${answers['reach.carrier']}`,
          }
        : (answers['reach.carrier'] ?? carrierDefault) === 'plivo'
          ? { ...PHONE_PATH_ADAPTERS, channel: 'channel.phone-plivo', numbers: 'numbers.plivo' }
          : PHONE_PATH_ADAPTERS;
  /** The phone path's own steps apply once its adapters are chosen. */
  let stagesNumber = false;
  let numberChoice: Answers[string] | undefined;
  let needsPublicAddress = false;
  /** Whether it joins online meetings from the calendar: asked once a calendar is chosen (PANT-3161). */
  let joins = false;
  /** The integrations this build can connect, in the type's order: the checklist's boxes. */
  const integrations: string[] = [];
  for (const ask of preset.asks) {
    if (only !== undefined && ask.capability !== only) continue;
    const rawAdapters = setupAdapters(registry, ask.capability);
    if (rawAdapters.length === 0) {
      unavailable.push(ask.capability);
      continue;
    }
    const groupId = setupGroup(ask.capability);
    // A stack piece is asked by its own section, by "How it is built", or not at all (skipped with its section).
    const home = only === undefined && isStackPiece(ask.capability) ? pieceHome(ask.capability, answers) : undefined;
    if (home === 'deferred' || (home === undefined && skipped(groupId))) continue;
    // An integration's picker opens only when its box on the checklist is ticked (PANT-3161).
    if (only === undefined && home === undefined && groupId === 'integrations') {
      integrations.push(ask.capability);
      if (!ticked(answers, ask.capability)) continue;
    }
    const inStack = home === 'stack';
    const isInternalMemory = preset.id === 'internal-call-centre' && ask.capability === MEMORY_CAPABILITY;
    const bookingNote =
      ask.capability === BOOKING_CAPABILITY ? calendarForBooking(answers, offeredIds(rawAdapters)) : undefined;
    const preferMnemosyne = ask.capability === MEMORY_CAPABILITY && opts?.mnemosyneSpaces === true;
    const withholdMnemosyne =
      ask.capability === MEMORY_CAPABILITY &&
      !preferMnemosyne &&
      preset.current?.[MEMORY_CAPABILITY] !== MEMORY_MNEMOSYNE;
    const offered = withholdMnemosyne ? rawAdapters.filter((adapter) => adapter.id !== MEMORY_MNEMOSYNE) : rawAdapters;
    const adapters = preferMnemosyne
      ? [...offered].sort((a, b) => {
          const aMnem = a.id === MEMORY_MNEMOSYNE ? 0 : 1;
          const bMnem = b.id === MEMORY_MNEMOSYNE ? 0 : 1;
          return aMnem - bMnem;
        })
      : isInternalMemory
        ? [...offered].sort((a, b) => {
            const aBuiltin = a.id === 'memory.builtin' ? 1 : 0;
            const bBuiltin = b.id === 'memory.builtin' ? 1 : 0;
            return aBuiltin - bBuiltin;
          })
        : offered;
    const group = inStack ? stack : groups[groupId];
    // In settings there is no reach question to choose the carrier on the operator's behalf.
    const phoneAdapter = only === undefined && !inStack ? phonePath[ask.capability] : undefined;
    const choice = choiceStep(
      ask,
      adapters,
      phoneAdapter === undefined ? undefined : { adapter: phoneAdapter, chosen: byPhone },
      only === undefined &&
        !inStack &&
        (ASKED_LATER.includes(ask.capability) ||
          // Browser voice without a phone number is already chosen: asking again offers None by default.
          (ask.capability === VOICE_RUNTIME_CAPABILITY && !byPhone && reachesByBrowserVoice(answers))),
      [
        ...(isInternalMemory ? ['Account records for an internal call centre live in the chosen memory adapter.'] : []),
        ...(bookingNote === undefined ? [] : [bookingNote]),
        ...(settings && withholdMnemosyne && offered.length < rawAdapters.length
          ? [
              `${optionLabel(adapterChoiceKey(ask.capability), MEMORY_MNEMOSYNE)} is unavailable. Cardea could not confirm that the server supports separate spaces.`,
            ]
          : []),
      ].join('\n') || undefined,
      inStack ? { default: stackDefault(ask, adapters, answers), silent: !choosesEachPiece(answers) } : undefined,
      {
        answers,
        ...(preset.storedModel ? { storedModel: preset.storedModel } : {}),
        ...(preset.current ? { current: preset.current } : {}),
      },
    );
    const chosen = adapters.find((adapter) => adapter.id === answers[adapterChoiceKey(ask.capability)]);
    const own = chosen === undefined ? {} : withSuggestions(chosen.id, adapterAnswers(chosen.id, answers), answers);
    const steps =
      chosen === undefined
        ? []
        : chosen.wizardSteps
            .filter((step) => step.when === undefined || step.when(own))
            // Cal.com booking on the Cal.com calendar of this run: the account is asked once, on the calendar (PANT-3165).
            .filter(() => only !== undefined || sharedCalendar(chosen.id, answers) === undefined)
            .map((step) => adapterStep(chosen, step, preset.current, only === undefined, answers));
    for (const { view } of steps) {
      if (chosen?.id === 'channel.phone-plivo' && (own.callers || own.menu || own.acceptFrom)) {
        // Answers files from before the shared-number question already specify routing.
        const shared = view.fields.find((field) => field.name === 'channel.phone-plivo.shared');
        if (shared) shared.default = true;
      }
      if (settings) continue;
      if (chosen?.id === 'voice_runtime.carrier_speech') {
        if (phonePath.channel === 'channel.phone-plivo')
          view.help = 'Deepgram turns Plivo calls into text and speaks replies unless you choose another voice.';
        else if (phonePath.channel === 'channel.phone-twilio')
          view.help = 'Twilio listens to callers and speaks replies.';
        for (const field of view.fields) field.silent = true;
      }
      if (view.id === 'llm.google.model' && !choosesEachPiece(answers)) {
        for (const field of view.fields) field.silent = true;
      }
    }
    if (inStack) {
      // Piece by piece: each choice, then the chosen adapter's own steps.
      stackSteps.set(ask.capability, [choice, ...steps]);
      continue;
    }
    group.choices.push(choice);
    if (chosen === undefined) continue;
    if (group === reach) reachSteps.set(ask.capability, steps);
    else group.adapterSteps.push(...steps);
    if (chosen.id === 'booking.calcom' || chosen.id === 'booking.calendly')
      group.adapterSteps.push(coreStep(bookingStep));
    if (chosen.id === 'booking.google') group.adapterSteps.push(coreStep(googleBookingStep));
    // Whatever the calendar, it is asked once whether the receptionist joins meetings from it, no by
    // default on the phone path (PANT-3161); which events are invitations follows a yes only.
    if (ask.capability === CALENDAR_CAPABILITY) {
      const kept = preset.invitations?.auto_join;
      group.adapterSteps.push(
        coreStep(joinMeetingsStep(kept !== undefined ? kept !== 'off' : answersMeetings(answers) || !byPhone)),
      );
      joins = asksMeetings(answers);
      if (joins) {
        group.adapterSteps.push(coreStep(invitationsStep(preset.invitations)));
        if (hasAddressStep(answers)) {
          const proposed = proposedInviteAddress(answers, preset.invitations);
          const optional = opts?.scripted === true && preset.invitations !== undefined;
          group.adapterSteps.push(coreStep(inviteAddressStep(preset.invitations, proposed, optional)));
        }
        const brand = answers[BRAND_KEY];
        group.adapterSteps.push(
          coreStep(openingLineStep(preset.invitations, typeof brand === 'string' ? brand : undefined)),
        );
      }
    }
    if ((chosen.routes?.length ?? 0) > 0) needsPublicAddress = true;
    if (
      ask.capability === NUMBERS_CAPABILITY &&
      chosen.wizardSteps.some((step) => step.fields.some((field) => field.name === NUMBER_CHOICE_FIELD)) &&
      own[NUMBER_CHOICE_FIELD] !== undefined &&
      own[NUMBER_CHOICE_FIELD] !== 'skip'
    ) {
      stagesNumber = true;
      numberChoice = own[NUMBER_CHOICE_FIELD];
    }
  }
  for (const capability of [
    ...REACH_STEP_ORDER,
    ...[...reachSteps.keys()].filter((c) => !REACH_STEP_ORDER.includes(c)),
  ]) {
    reach.adapterSteps.push(...(reachSteps.get(capability) ?? []));
  }
  // Asked of a type that may respond; the second step only once answering is chosen.
  const answering =
    preset.level !== 'responding' || preset.id === 'incoming-calls'
      ? []
      : [
          coreStep(talksFirst(answers) ? quieted(answersStep(preset.answers)) : answersStep(preset.answers)),
          ...(answeringEnabled(answers) ? [coreStep(answersRulesStep(preset.answers))] : []),
        ];
  const chosenChannel = answers[adapterChoiceKey(CHANNEL_CAPABILITY)];
  const canRecordMeetings =
    preset.invitations?.canRecord ??
    (byPhone || (typeof chosenChannel === 'string' && MEETING_AUDIO_CHANNELS.includes(chosenChannel)));
  const meetingRecording: ResolvedStep[] = [];
  if (joins) {
    if (canRecordMeetings) meetingRecording.push(coreStep(MEETING_RECORDING_STEP));
    else notes.push(MEETING_RECORDING_UNSUPPORTED_NOTE);
  }
  const accounts = preset.id === 'internal-call-centre' ? [coreStep(accountsStep(preset.accounts))] : [];
  if (only === ANSWERS_SECTION) {
    return { steps: [...answering, coreStep(REVIEW_STEP), coreStep(APPLY_STEP)], unavailable, notes };
  }
  if (only === ACCOUNTS_SECTION) {
    return { steps: [...accounts, coreStep(REVIEW_STEP), coreStep(APPLY_STEP)], unavailable, notes };
  }
  // One capability reconfigured on its own: its choice and its adapter's steps, then review and apply.
  if (only !== undefined) {
    return {
      steps: [
        ...Object.values(groups).flatMap((group) => [...group.choices, ...group.adapterSteps]),
        ...meetingRecording,
        coreStep(REVIEW_STEP),
        coreStep(APPLY_STEP),
      ],
      unavailable,
      notes,
    };
  }
  const browserVoice = localVoiceAdapter(registry, answers);
  const browserVoiceSteps =
    browserVoice === undefined
      ? []
      : browserVoice.wizardSteps
          .filter(
            (step) =>
              step.when === undefined ||
              step.when(withSuggestions(browserVoice.id, adapterAnswers(browserVoice.id, answers), answers)),
          )
          .map((step) => adapterStep(browserVoice, step, undefined, only === undefined, answers));
  const details = (group: StepGroup) => [...group.choices, ...group.adapterSteps];
  const sections: Record<SetupChoice, ResolvedStep[]> = {
    model: [...modelSteps(answers).map(coreStep), ...details(groups.model)],
    phone: [
      coreStep(reachStep(answers)),
      ...(byPhone && hasPlivo
        ? [
            coreStep({
              id: 'carrier',
              title: 'Phone carrier',
              help: [
                'Phone companies charge for the number each month and for each minute of calls.',
                'Choose Plivo to share a number or compare lower rates. It needs a separate speech service.',
                'Choose Twilio if you prefer one account for both calls and speech.',
                // Figures before the first spend (PANT-3164); the table and its sources are in adapters/prices.ts.
                `Typical prices as of ${PRICES_AS_OF}, billed by the phone company and the speech service, not Cardea:`,
                ...carriers.flatMap((carrier) => carrierPriceLine(carrier) ?? []),
              ].join('\n'),
              fields: [
                {
                  name: 'reach.carrier',
                  kind: 'choice',
                  label: 'Carrier',
                  required: true,
                  choices: carriers,
                  default: carrierDefault,
                  // The carriers the study recommends and nobody has built yet follow, greyed (PANT-3021).
                  options: [
                    ...choiceOptions({ name: 'reach.carrier', choices: carriers }),
                    ...plannedOptions(NUMBERS_CAPABILITY),
                  ],
                },
              ],
            }),
          ]
        : []),
      ...browserVoiceSteps,
      ...reach.choices,
      ...reach.adapterSteps,
      ...(stagesNumber
        ? [coreStep(phoneNumberStep(numberChoice)), coreStep(existingNumbersStep(homeCountry(answers)))]
        : []),
      ...(needsPublicAddress ? [coreStep(PUBLIC_ADDRESS_STEP)] : []),
    ],
    where: [
      ...whereSteps(answers).map(coreStep),
      coreStep(ADDRESS_STEP),
      ...(answers['operator_address.provider'] === 'own_url' ? [coreStep(ADDRESS_URL_STEP)] : []),
      ...details(groups.where),
    ],
    integrations: [
      ...(integrations.length === 0 ? [] : [coreStep(integrationsStep(integrations, answers))]),
      ...(showsMore(answers, integrations) ? [coreStep(moreIntegrationsStep(integrations, answers))] : []),
      ...details(groups.integrations),
    ],
    [CHARACTER_CAPABILITY]: [
      ...details(groups[CHARACTER_CAPABILITY]),
      coreStep(characterStep(registry.byCapability(CHARACTER_CAPABILITY), joins)),
      ...(answers[CHARACTER_MODE_KEY] === FLAYR
        ? registry
            .byCapability(CHARACTER_CAPABILITY)
            .filter((a) => a.id === FLAYR)
            .flatMap((a) => a.wizardSteps.map((step) => adapterStep(a, step, undefined, only === undefined)))
        : []),
      ...(wantsCharacterFolder(answers) ? [coreStep(CHARACTER_FOLDER_STEP)] : []),
    ],
  };
  const characterNote = characterReviewNote(answers, joins);
  if (characterNote !== undefined) notes.push(characterNote);
  oneModelQuestion(
    sections.model.map((step) => step.view),
    answers,
  );
  preferLocalModel(
    sections.model.map((step) => step.view),
    answers,
  );
  /** A new receptionist for the team has no phone line: callers from outside must not reach it (PANT-3339). */
  const teamOnly = rolesOf(answers)[0]?.audience === 'inside' && answers['reach.phone'] === undefined;
  const talkFirst = talksFirst(answers);
  const sectionOf = (choice: (typeof SETUP_CHOICES)[number]) => {
    const settled = choice.id !== 'model' && (talkFirst || (choice.id === 'phone' && teamOnly));
    const head = choiceHeader(choice, { phoneSetUp: byPhone, answers });
    const header = coreStep(settled ? quieted(head, true) : head);
    header.view.skipField = `${choice.id}.skip`;
    const section = skipped(choice.id) ? [header] : [header, ...sections[choice.id]];
    for (const step of section) step.view.choiceIndex = SETUP_CHOICES.indexOf(choice);
    numberSection(section, choice.title);
    return section;
  };
  // How it thinks comes with the model it is about (PANT-3537).
  const thinking = thinkingStep(answers);
  if (thinking !== undefined) sections.model.push(coreStep(thinking));
  const model = SETUP_CHOICES.filter((choice) => choice.id === 'model').flatMap(sectionOf);
  const choices = SETUP_CHOICES.filter((choice) => choice.id !== 'model').flatMap(sectionOf);
  // The fifth choice, after the four (D75): the recommended set unless each piece is chosen by hand.
  const rows = stackRows(answers, (capability) =>
    capability === STORAGE_PIECE
      ? STORAGE_ADAPTER_CHOICES
      : setupAdapters(registry, capability).map((adapter) => adapter.id),
  );
  const stackHead = coreStep(talkFirst ? quieted(stackHeader(rows)) : stackHeader(rows));
  stackHead.view.skipField = STACK_RECOMMENDED_KEY;
  stackHead.view.stack = rows;
  const storage = coreStep(storageStep(answers));
  const stackSection = [
    stackHead,
    ...STACK_ASK_ORDER.flatMap((capability) => stackSteps.get(capability) ?? []),
    storage,
    ...(needsStorageFolder(answers) ? [coreStep(STORAGE_FOLDER_STEP)] : []),
  ];
  for (const step of stackSection) step.view.choiceIndex = SETUP_CHOICES.length;
  numberSection(stackSection, stackHead.view.title);
  // Who answers and for what, before anything technical (PANT-3395): the assistants, their roles, the
  // business they answer for, what each role may know, and which assistant does which role.
  const roles = [
    ...assistantSteps(answers, opts?.roles),
    identityStep(answers, opts?.takenSlugs),
    ...roleSteps(answers, opts?.roles),
  ].map(coreStep);
  numberSection(roles, ROLES_SECTION_TITLE);
  notes.push(...roleNotes(answers, opts?.roles));
  /** A step after the model. "Talk to it first" answers it with its defaults and leaves it for later. */
  const rest = (step: CoreWizardStep) => coreStep(talkFirst ? quieted(step) : step);
  return {
    steps: [
      ...roles,
      ...model,
      coreStep(TALK_FIRST_STEP),
      ...choices,
      rest(TYPE_STEP),
      rest(ROOM_SOUND_STEP),
      ...stackSection,
      rest(
        (choosesEachPiece(answers) || answers[BRAIN_MODEL_KEY] !== undefined) &&
          answers[adapterChoiceKey(LLM_CAPABILITY)] &&
          answers[adapterChoiceKey(LLM_CAPABILITY)] !== NO_ADAPTER
          ? screeningWithBrain()
          : SCREENING_STEP,
      ),
      rest(
        forwardTargetStep(
          homeCountry(answers),
          answers['adapters.channel'] === 'channel.phone-telnyx' ? TELNYX_TRANSFER : undefined,
        ),
      ),
      // How it sounds (PANT-3007): defaulted, so Enter or a script that leaves it out keeps the defaults.
      rest(soundStep(answers)),
      // Asking for context first (PANT-2946): one question, Enter for later; the lines only when written now.
      rest(CONTEXT_ASKS_NOW_STEP),
      ...(writesContextAsksNow(answers) ? [coreStep(CONTEXT_ASKS_STEP)] : []),
      ...answering,
      ...accounts,
      ...(preset.records ? [coreStep(recordingStep(answers))] : []),
      ...meetingRecording,
      coreStep(REVIEW_STEP),
      coreStep(APPLY_STEP),
      coreStep(VERIFY_STEP),
    ],
    unavailable,
    notes,
  };
}

/**
 * Why `value` is not a usable answer to `field`, naming the field, or `undefined` when it is. The
 * prompt, a scripted run and an answers document are all held to this one rule.
 */
export function fieldProblem(field: PlanField, value: AnswerValue): string | undefined {
  if (value === undefined) return `${field.name} has no answer (${field.label}).`;
  const empty = typeof value === 'string' && value.trim() === '';
  if (empty && field.kind !== 'boolean') {
    // Led by the words the person read (PANT-3163); the key follows for an answers document.
    return field.required ? `${fieldWords(field.label)} is required (${field.name}).` : undefined;
  }
  switch (field.kind) {
    case 'secret':
      return value === SECRET_PROVIDED || (value === SECRET_LATER && field.later !== undefined)
        ? undefined
        : `${field.name} is a protected value: type it at the prompt or name a file holding it as ${field.name}_FILE in an answers file. It is never given inline.`;
    case 'boolean':
      return typeof value === 'boolean' ? undefined : `${field.name} must be true or false.`;
    case 'choice': {
      const choices = field.choices ?? [];
      // A planned option is named by its ticket, not by "must be one of" (PANT-3021).
      const planned = field.options?.find(
        (option) =>
          option.planned !== undefined && (option.value === value || option.value.endsWith(`.${String(value)}`)),
      );
      if (planned !== undefined)
        return `${field.name}: ${plannedRefusal(planned.value) ?? 'that choice is planned, not built yet.'}`;
      return typeof value === 'string' && (choices.includes(value) || field.accepts?.includes(value) === true)
        ? undefined
        : `${field.name} must be one of: ${choices.join(', ')}.${otherHint(field.name, choices)}`;
    }
    case 'multi': {
      const choices = field.choices ?? [];
      if (typeof value === 'string' && field.accepts?.includes(value.trim())) return undefined;
      return typeof value === 'string' && pickedOf(value).every((id) => choices.includes(id))
        ? undefined
        : `${field.name} must be one or more of: ${choices.join(', ')}, separated by commas.`;
    }
    default:
      return typeof value === 'string' ? undefined : `${field.name} must be text.`;
  }
}

/** A field's label as words in a sentence: no closing "?" or ":", no trailing note in brackets. */
export function fieldWords(label: string): string {
  return label.replace(/\s*\([^()]*\)\s*$/, '').replace(/[?:]\s*$/, '');
}

/** A choice that offers "other" takes the name itself in the answer beside it; say which one. */
function otherHint(name: string, choices: readonly string[]): string {
  return choices.includes('other') ? ` For any other, answer "other" and set ${name}_other to its name.` : '';
}

function problemsOf(step: ResolvedStep, answers: Answers): string[] {
  const problems = step.view.fields.flatMap((field) => fieldProblem(field, answers[field.name]) ?? []);
  if (problems.length > 0) return problems;
  const failed = step.check?.(answers);
  return failed === undefined ? [] : [`${step.view.id}: ${failed}`];
}

/**
 * The assistants and their roles, the model, whether to talk to it first, then the phone, where it runs
 * and the rest, each skippable, short follow-ups, and review, apply and verify (PANT-3395).
 * With `only`, the plan reconfigures that one capability of an existing receptionist (B6.8): its
 * adapter choice, the chosen adapter's steps, review and apply. Nothing else is asked.
 */
export function buildWizardPlan(
  registry: Registry,
  preset: TypePreset,
  answers: Answers,
  only?: string,
  opts?: WizardPlanOptions,
): WizardPlan {
  const { steps, unavailable, notes } = resolve(registry, preset, answers, only, opts);
  for (const step of steps) labelChoices(step.view.fields);
  const next = steps.find((step) => problemsOf(step, answers).length > 0);
  return {
    steps: steps.map((step) => step.view),
    next: next?.view ?? null,
    unavailable,
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/**
 * Why one step of the plan cannot be taken as answered: one line per field without a usable answer,
 * or the step's own check when every field has one. Empty when the step is complete or not in the plan.
 */
export function stepProblems(
  registry: Registry,
  preset: TypePreset,
  stepId: string,
  answers: Answers,
  only?: string,
  opts?: WizardPlanOptions,
): string[] {
  const step = resolve(registry, preset, answers, only, opts).steps.find((candidate) => candidate.view.id === stepId);
  return step === undefined ? [] : problemsOf(step, answers);
}
