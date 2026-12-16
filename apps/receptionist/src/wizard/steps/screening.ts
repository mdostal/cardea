// The wizard's screening and forward-target steps (s1-wizard-e2e, D19, D21, D35). Screening is what
// the receptionist asks and what makes a caller a fit; the forward target is the one number a fit
// caller is put through to. Both have a usable answer on Enter: the three standard questions, no
// fit criteria and no forward target, which gives a receptionist that takes a message from everyone.
//
// The answers become the `screening` rule block of the receptionist's settings. The forward number
// is validated and stored in international form; it lives in the settings and nowhere else, and the
// model only ever sees the target's label.
import type { Answers } from '@cardea/conversation';
import { CHATTINESS, type Chattiness, DEFAULT_CHATTINESS } from '../../contracts/screening.js';
import { parseScreeningConfig, ScreeningConfigError } from '../../screening/index.js';
import { SCREENING_SETTINGS_VERSION } from '../../settings/screening-source.js';
import type { CoreWizardStep } from '../plan.js';

export const SCREENING_STEP_ID = 'screening';
export const FORWARD_TARGET_STEP_ID = 'forward_target';

export const FIT_CRITERIA_KEY = 'screening.fit_criteria';
export const GREETING_KEY = 'screening.greeting';
export const CHATTINESS_KEY = 'screening.chattiness';
export const FORWARD_LABEL_KEY = 'forward.label';
export const FORWARD_NUMBER_KEY = 'forward.number';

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
export function screeningBlock(answers: Answers, receptionistName: string): Record<string, unknown> {
  const number = text(answers[FORWARD_NUMBER_KEY]);
  const greeting = text(answers[GREETING_KEY]);
  const setup = parseScreeningConfig({
    receptionistName,
    fitCriteria: lines(answers[FIT_CRITERIA_KEY]),
    ...(greeting === '' ? {} : { greeting }),
    forwardTargets:
      number === ''
        ? []
        : [{ id: OPERATOR_TARGET_ID, label: text(answers[FORWARD_LABEL_KEY]) || DEFAULT_FORWARD_LABEL, e164: number }],
  });
  const { operatorSegments: _segments, ...block } = setup;
  return { version: SCREENING_SETTINGS_VERSION, ...structuredClone(block) };
}

/**
 * The manner the operator chose, or undefined for `normal`: that is what an unset `chattiness` means
 * already, and leaving it unset lets a character's own manner apply (D65, D80).
 */
export function chattinessFrom(answers: Answers): Exclude<Chattiness, 'normal'> | undefined {
  const chosen = CHATTINESS.find((level) => level === answers[CHATTINESS_KEY]);
  return chosen === 'brief' || chosen === 'chatty' ? chosen : undefined;
}

/** Why the two steps' answers are not usable, in the operator's words, or `undefined`. */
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
          ? `${FORWARD_NUMBER_KEY} is ${issue.message}, like +15555550123.`
          : `${issue.field.startsWith('forwardTargets') ? FORWARD_LABEL_KEY : issue.field.startsWith('greeting') ? GREETING_KEY : FIT_CRITERIA_KEY}: ${issue.message}.`,
      )
      .join(' ');
  }
}

export const SCREENING_STEP: CoreWizardStep = {
  id: SCREENING_STEP_ID,
  title: 'Screening',
  help: [
    'The receptionist asks every caller for their name, their company and what the call is about.',
    'Fit criteria say which callers should be put through to you, for example "a client with an',
    'active project; someone asking for a quote". Separate several with ";". With none, nobody is',
    'put through and every caller leaves a message. Callers never hear the criteria.',
    'Press Enter for the standard greeting, or type your own.',
    'Small talk: "brief" gives a caller\'s hello or joke a few friendly words back, "normal" one short',
    'sentence, "chatty" may add a friendly remark of its own. It is manner only: at every level the',
    'receptionist asks the same questions and puts through the same callers.',
  ].join('\n'),
  fields: [
    { name: FIT_CRITERIA_KEY, label: 'Who should be put through (separate with ";")', kind: 'text', required: false },
    { name: GREETING_KEY, label: 'Greeting (Enter for the standard one)', kind: 'text', required: false },
    {
      name: CHATTINESS_KEY,
      label: 'How much small talk it returns',
      kind: 'choice',
      required: false,
      default: DEFAULT_CHATTINESS,
      choices: [...CHATTINESS],
    },
  ],
  check: (answers) => problem(answers, ['fitCriteria', 'greeting']),
};

export const FORWARD_TARGET_STEP: CoreWizardStep = {
  id: FORWARD_TARGET_STEP_ID,
  title: 'Where a fit caller is put through',
  help: [
    'The phone number a caller who fits is forwarded to, in international form like +15555550123,',
    'and what the receptionist calls it ("the owner"). Leave the number empty to take a message from',
    'every caller. If the forwarded call is not answered, the caller is asked for a message instead.',
    'The number is stored in this receptionist’s settings; callers and the model never see it.',
  ].join('\n'),
  fields: [
    { name: FORWARD_NUMBER_KEY, label: 'Number to forward to (empty: messages only)', kind: 'text', required: false },
    {
      name: FORWARD_LABEL_KEY,
      label: 'What to call it',
      kind: 'text',
      required: false,
      default: DEFAULT_FORWARD_LABEL,
    },
  ],
  check: (answers) => problem(answers, ['forwardTargets']),
};
