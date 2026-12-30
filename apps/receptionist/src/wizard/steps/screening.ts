// The wizard's screening and forward-target steps (s1-wizard-e2e, D19, D21, D35). Screening is what
// the receptionist asks and what makes a caller a fit; the forward target is the one number a fit
// caller is put through to. Both have a usable answer on Enter: the three standard questions, no
// fit criteria and no forward target, which gives a receptionist that takes a message from everyone.
//
// The answers become the `screening` rule block of the receptionist's settings. The forward number
// is validated and stored in international form; it lives in the settings and nowhere else, and the
// model only ever sees the target's label.
import type { Answers } from '@cardea/conversation';
import type { CountryCode } from 'libphonenumber-js';
import type { RoleWay } from '../../assistants/role-ways.js';
import { SELLER_HANDLING_DEFAULT, SELLER_HANDLINGS, type SellerHandling } from '../../contracts/index.js';
import { teamGreeting } from '../../screening/config.js';
import { parseScreeningConfig, ScreeningConfigError } from '../../screening/index.js';
import { BRAIN_MODEL_MAX, BRAIN_MODEL_PATTERN } from '../../settings/schema.js';
import { SCREENING_SETTINGS_VERSION } from '../../settings/screening-source.js';
import { isPersonal, spokenName } from '../../store/answers-for.js';
import { homeCountry, internationalNumber, numberFormatHint } from '../number-format.js';
import type { ChoiceOption } from '../options.js';
import type { CoreWizardStep } from '../plan.js';

export const SCREENING_STEP_ID = 'screening';
export const FORWARD_TARGET_STEP_ID = 'forward_target';

export const FIT_CRITERIA_KEY = 'screening.fit_criteria';
export const GREETING_KEY = 'screening.greeting';
export const FORWARD_LABEL_KEY = 'forward.label';
export const FORWARD_NUMBER_KEY = 'forward.number';
/** What the receptionist does with sellers and would-be partners (PANT-3540); the settings key of the same name. */
export const SELLERS_HANDLING_KEY = 'sellers.handling';

/** The three ways, ticked one first. */
export const SELLERS_HANDLING_OPTIONS: readonly ChoiceOption[] = [
  {
    value: 'hear_out',
    label: 'Sellers and would-be partners: hear them out once, ask for one page, put it on file, tell me later',
  },
  { value: 'decline', label: 'Decline them politely' },
  { value: 'send_through', label: 'Send them to me' },
];

/** The answer to the sellers question, or `undefined` when it is not one of the three; left out, the default. */
export function sellersHandlingOf(answers: Answers): SellerHandling | undefined {
  const value = answers[SELLERS_HANDLING_KEY];
  if (value === undefined || value === '') return SELLER_HANDLING_DEFAULT;
  return (SELLER_HANDLINGS as readonly unknown[]).includes(value) ? (value as SellerHandling) : undefined;
}

const SELLERS_RULE = `What to do with sellers and would-be partners (${SELLERS_HANDLING_KEY}) must be one of ${SELLER_HANDLINGS.join(', ')}.`;

/** The id of the one forward target setup creates. */
export const OPERATOR_TARGET_ID = 'operator';
export const DEFAULT_FORWARD_LABEL = 'the owner';

const text = (value: Answers[string]): string => (typeof value === 'string' ? value.trim() : '');

/** The lines of a one-line answer: separated by ";". */
function lines(value: Answers[string]): string[] {
  return text(value)
    .split(';')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The screening rule block these answers describe, as the settings store it. Throws `ScreeningConfigError`. */
export function screeningBlock(answers: Answers, brand: string, way?: RoleWay): Record<string, unknown> {
  const receptionistName = spokenName(brand);
  // A number written as at home is read in the operator's country (PANT-2746, f16).
  const typed = text(answers[FORWARD_NUMBER_KEY]);
  const number = typed === '' ? '' : (internationalNumber(typed, homeCountry(answers)) ?? typed);
  const greeting = text(answers[GREETING_KEY]) || (way?.opensWithHelp ? teamGreeting(receptionistName) : '');
  const setup = parseScreeningConfig({
    receptionistName,
    ...(isPersonal(brand) ? { personal: true } : {}),
    fitCriteria: lines(answers[FIT_CRITERIA_KEY]),
    ...(greeting === '' ? {} : { greeting }),
    ...(way?.questions === undefined ? {} : { questions: way.questions }),
    forwardTargets:
      number === ''
        ? []
        : [{ id: OPERATOR_TARGET_ID, label: text(answers[FORWARD_LABEL_KEY]) || DEFAULT_FORWARD_LABEL, e164: number }],
  });
  const { operatorSegments: _segments, ...block } = setup;
  return { version: SCREENING_SETTINGS_VERSION, ...structuredClone(block) };
}

/** Why the two steps' answers are not usable, in the operator's words, or `undefined`. */
/** A refusal leads with the field's label; the answers key follows for answers files (PANT-3163). */
function worded(field: string): string {
  if (field.startsWith('forwardTargets')) return `What the assistant calls it (${FORWARD_LABEL_KEY})`;
  if (field.startsWith('greeting')) return `Your own greeting (${GREETING_KEY})`;
  return `Who should reach you (${FIT_CRITERIA_KEY})`;
}

function problem(answers: Answers, fields: readonly string[]): string | undefined {
  try {
    screeningBlock(answers, 'Example');
    return undefined;
  } catch (error) {
    if (!(error instanceof ScreeningConfigError)) throw error;
    const mine = error.issues.filter((issue) => fields.some((field) => issue.field.startsWith(field)));
    if (mine.length === 0) return undefined;
    return mine
      .map((issue) =>
        issue.field.endsWith('e164')
          ? `Number to ring is ${issue.message} (${FORWARD_NUMBER_KEY}). ${numberFormatHint(homeCountry(answers))}`
          : `${worded(issue.field)}: ${issue.message}.`,
      )
      .join(' ');
  }
}

// Without "Press Enter", which submits a page in a browser (PANT-2746, f18), and saying what an empty
// list means as a choice, with urgent callers as an example, not as a warning (f36).
export const SCREENING_STEP: CoreWizardStep = {
  id: SCREENING_STEP_ID,
  title: 'Who gets put through to you?',
  help: [
    'Every caller is asked for their name, their company and what the call is about.',
    'Say who should reach you, for example "a client with an active project; someone with an urgent problem".',
    'Put ";" between them. Callers never hear this list.',
    'Leave it empty and every caller leaves a message.',
    'Sellers and would-be partners are heard out once and asked for one page; you see them in the daily list.',
  ].join('\n'),
  fields: [
    { name: FIT_CRITERIA_KEY, label: 'Who should reach you', kind: 'text', required: false },
    { name: GREETING_KEY, label: 'Your own greeting (optional)', kind: 'text', required: false },
    {
      name: SELLERS_HANDLING_KEY,
      label: 'Sellers and would-be partners',
      kind: 'choice',
      required: false,
      choices: [...SELLER_HANDLINGS],
      options: [...SELLERS_HANDLING_OPTIONS],
      default: SELLER_HANDLING_DEFAULT,
    },
  ],
  check: (answers) =>
    sellersHandlingOf(answers) === undefined ? SELLERS_RULE : problem(answers, ['fitCriteria', 'greeting']),
};

export const BRAIN_MODEL_KEY = 'brain.model';

export function screeningWithBrain(): CoreWizardStep {
  return {
    ...SCREENING_STEP,
    help:
      SCREENING_STEP.help +
      '\nThe deep thinker behind the quick model can be another model. It gets the conversation. Leave it empty for the usual one; a model of another company is chosen in the settings.',
    fields: [
      ...SCREENING_STEP.fields,
      { name: BRAIN_MODEL_KEY, label: 'Name of the deep thinker (optional)', kind: 'text', required: false },
    ],
    check: (answers) => {
      const model = text(answers[BRAIN_MODEL_KEY]);
      if (model && (model.length > BRAIN_MODEL_MAX || !BRAIN_MODEL_PATTERN.test(model)))
        return 'Enter a model name without spaces.';
      return SCREENING_STEP.check?.(answers);
    },
  };
}

// The number format with an example in the operator's own country, and a number written as at home is
// taken (PANT-2746, f16: ten of thirty simulated personas stopped at "international form").
/** `cost` is the carrier's own price for putting a caller through, when it has one. */
export function forwardTargetStep(country?: CountryCode, cost?: string): CoreWizardStep {
  return {
    id: FORWARD_TARGET_STEP_ID,
    title: 'Which number should ring?',
    help: [
      `Callers you want to talk to are put through here. This is usually your own mobile. ${numberFormatHint(country)}`,
      'If you do not answer, the caller leaves a message. Callers and the AI model never see the number.',
      'Leave it empty and every caller leaves a message.',
      ...(cost ? [cost] : []),
    ].join('\n'),
    fields: [
      { name: FORWARD_NUMBER_KEY, label: 'Number to ring (optional)', kind: 'text', required: false },
      {
        name: FORWARD_LABEL_KEY,
        label: 'What the assistant calls it',
        kind: 'text',
        required: false,
        default: DEFAULT_FORWARD_LABEL,
      },
    ],
    check: (answers) => problem(answers, ['forwardTargets']),
  };
}

/** The step with an example that names no country, for an answers document. */
export const FORWARD_TARGET_STEP: CoreWizardStep = forwardTargetStep();
