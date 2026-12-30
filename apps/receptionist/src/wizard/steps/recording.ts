// The wizard's recording step (D26, B6.19): whether call audio is recorded is asked outright. The
// suggested answer, "record", is preselected at the prompt, but there is no silent default: a scripted
// run that leaves the answer out is refused, naming the field. While audio recording is on, callers
// are always told; `announce` cannot be false then.
import type { Answers } from '@cardea/conversation';
import { ROLE_WAYS } from '../../assistants/role-ways.js';
import { wearAssistant } from '../../assistants/wear.js';
import { MEETING_AUDIO_LINE } from '../../meetings/behaviour/lines.js';
import { RECORDING_PATHS_TEXT } from '../../recording/paths.js';
import {
  announceRecording,
  LONG_WORDING,
  type Names,
  OWN_WORDING_MAX,
  ownWordingProblem,
  SHORT_WORDING,
  spokenOpening,
} from '../../recording/wording.js';
import { renderGreeting } from '../../screening/config.js';
import { parseScreeningConfig } from '../../screening/index.js';
import type { CoreWizardStep, PlanField } from '../plan.js';
import { BRAND_KEY } from './core.js';
import { assistantsOf, normalizeRoleAnswers, roleChoiceOf } from './roles.js';
import { screeningBlock } from './screening.js';

export const RECORDING_STEP_ID = 'recording';
export const RECORDING_AUDIO_KEY = 'recording.audio_default';
export const RECORDING_ANNOUNCE_KEY = 'recording.announce';
/** How callers are told (PANT-4294): `short`, `long`, or `own` with the sentence in the answer beside it. */
export const RECORDING_WORDING_KEY = 'recording.wording';
export const RECORDING_OWN_KEY = 'recording.own_sentence';

export const MEETING_RECORDING_STEP_ID = 'meeting_recording';
export const MEETING_RECORD_AUDIO_KEY = 'meetings.record_audio';

/** Shown on the review page when meetings are set up without dialling in: the Meetings page asks instead (PANT-4250). */
export const MEETING_RECORDING_UNSUPPORTED_NOTE = `${MEETING_RECORD_AUDIO_KEY}: not asked here; until you choose on the Meetings page, only a transcript is kept.`;

/** Said on both recording questions (PANT-3400): without audio, Cardea keeps text and nothing else. */
export const ONLY_TEXT_LINE =
  'Only text is kept unless you choose to record: the transcript and the notes of each call. Keeping audio is your choice.';

/** The consent and retention reminder, shown with the question. */
// The decision first, then patient and client data, then the details (PANT-2746, f30: seven of thirty
// simulated personas skimmed past the legal text; f41: five hesitated over patient data).
export const RECORDING_REMINDER = [
  'Whether the sound of phone calls is recorded. A written transcript is kept either way.',
  // PANT-3400: plainly, what is kept without a recording.
  ONLY_TEXT_LINE,
  'When audio is recorded, callers are told before they are asked anything. You choose the words. Saying "stop recording" always stops it.',
  'Patient or client details: a recording can hold them. If your work has rules on that, do not record unless they allow it.',
  'Where it stays: the transcript on this machine. The recording is with your phone company, or on this machine when that is Plivo. You can delete both, and the sound is deleted after 30 days unless you change that.',
  'Cost: your phone company may charge for recording a call and for keeping it.',
  'Consent: in some places callers must agree to a recording first. Check the rules where you and your callers are; following them is up to you.',
  RECORDING_PATHS_TEXT,
  'Changing this later needs your OK.',
].join('\n');

/** Shown with the meeting audio recording question when the joiner can record. */
export const MEETING_RECORDING_REMINDER = [
  ONLY_TEXT_LINE,
  `When a meeting is recorded, everyone in it hears: "${MEETING_AUDIO_LINE}"`,
  'Consent: check the rules where you and the others are before you turn this on.',
  'Changing this later needs your OK.',
].join('\n');

export const MEETING_RECORDING_STEP: CoreWizardStep = {
  id: MEETING_RECORDING_STEP_ID,
  title: 'Meeting recording',
  help: MEETING_RECORDING_REMINDER,
  fields: [
    {
      name: MEETING_RECORD_AUDIO_KEY,
      label: 'Record meeting audio?',
      kind: 'boolean',
      required: true,
      // Preselected, never assumed: no `default`, so a run without the answer stops here.
      suggested: true,
      labels: { yes: 'record', no: 'do not record' },
    },
  ],
};

const ANNOUNCE_RULE = `${RECORDING_ANNOUNCE_KEY} cannot be false while audio recording is on: callers are always told when a call is recorded.`;

/** What a caller of the receptionist in these answers hears first, in one wording. */
function firstWords(answers: Answers, wording: string): string {
  let greeting: string | undefined;
  let names: Names = [];
  try {
    const brand = answers[BRAND_KEY];
    const roles = normalizeRoleAnswers(answers);
    const all = roles.ok ? roles.answers : answers;
    const role = roleChoiceOf(all);
    const { version: _version, ...block } = screeningBlock(
      all,
      typeof brand === 'string' && brand.trim() !== '' ? brand : 'Example Studio',
      ROLE_WAYS[role.template],
    );
    const setup = parseScreeningConfig(block);
    const assistant = assistantsOf(all).find((one) => one.slug === role.assistant);
    const worn = assistant === undefined ? setup : wearAssistant(setup, assistant);
    names = [worn.receptionistName, worn.assistantName];
    greeting = renderGreeting(worn.greeting, worn.receptionistName, worn.assistantName);
  } catch {
    // Answers the plan refuses anyway: the words are shown without a greeting.
  }
  return spokenOpening(announceRecording(wording, greeting, names));
}

const given = (answers: Answers, key: string): string => {
  const value = answers[key];
  return typeof value === 'string' ? value.trim() : '';
};

/** Why the wording these answers choose cannot be used, or undefined. */
function wordingProblem(answers: Answers): string | undefined {
  if (given(answers, RECORDING_WORDING_KEY) !== 'own') return undefined;
  const own = given(answers, RECORDING_OWN_KEY);
  if (own === '') return `Write the sentence callers hear (${RECORDING_OWN_KEY}), or choose one of the others.`;
  const problem = ownWordingProblem(own);
  return problem === undefined ? undefined : `Your own sentence (${RECORDING_OWN_KEY}) cannot be used: ${problem}.`;
}

/** True when the answers hold an own sentence: words callers hear, which a person approves (D41). */
export const recordingWordsAreOwn = (answers: Answers): boolean => given(answers, RECORDING_WORDING_KEY) === 'own';

function wordingFields(answers: Answers): PlanField[] {
  const records = answers[RECORDING_AUDIO_KEY] !== false;
  const own = recordingWordsAreOwn(answers);
  const typed = given(answers, RECORDING_OWN_KEY);
  const heard = (wording: string) => `Callers hear: “${firstWords(answers, wording)}”`;
  return [
    {
      name: RECORDING_WORDING_KEY,
      label: 'How callers are told',
      kind: 'choice',
      required: false,
      default: SHORT_WORDING,
      choices: [SHORT_WORDING, LONG_WORDING, 'own'],
      options: [
        { value: SHORT_WORDING, label: 'Short, as part of the greeting', about: heard(SHORT_WORDING) },
        { value: LONG_WORDING, label: 'A full sentence first', about: heard(LONG_WORDING) },
        {
          value: 'own',
          label: 'In my own words',
          about:
            own && typed !== '' && ownWordingProblem(typed) === undefined
              ? heard(typed)
              : 'You write the sentence. If it does not say plainly in English that the call is recorded, the full sentence is said before it.',
        },
      ],
      dependsOn: RECORDING_AUDIO_KEY,
      ...(records ? {} : { silent: true }),
    },
    {
      name: RECORDING_OWN_KEY,
      label: `Your own sentence, at most ${OWN_WORDING_MAX} characters`,
      kind: 'text',
      required: false,
      dependsOn: RECORDING_WORDING_KEY,
      ...(records && own ? {} : { silent: true, default: '' }),
    },
  ];
}

const WORDING_KEYS: readonly string[] = [RECORDING_WORDING_KEY, RECORDING_OWN_KEY];

/** The step with the exact first words each wording gives with these answers. */
export const recordingStep = (answers: Answers): CoreWizardStep => ({
  ...RECORDING_STEP,
  fields: [...RECORDING_STEP.fields.filter(({ name }) => !WORDING_KEYS.includes(name)), ...wordingFields(answers)],
});

export const RECORDING_STEP: CoreWizardStep = {
  id: RECORDING_STEP_ID,
  title: 'Call recording',
  help: RECORDING_REMINDER,
  fields: [
    {
      name: RECORDING_AUDIO_KEY,
      label: 'Record call audio?',
      kind: 'boolean',
      required: true,
      // Preselected, never assumed: no `default`, so a run without the answer stops here.
      suggested: true,
      labels: { yes: 'record', no: 'do not record' },
    },
    {
      name: RECORDING_ANNOUNCE_KEY,
      label: 'Tell callers the call is recorded',
      kind: 'boolean',
      required: true,
      default: true,
      silent: true,
    },
    ...wordingFields({}),
  ],
  check(answers) {
    return answers[RECORDING_AUDIO_KEY] === true && answers[RECORDING_ANNOUNCE_KEY] === false
      ? ANNOUNCE_RULE
      : wordingProblem(answers);
  },
};

/** The recording choice to store. */
export interface RecordingChoice {
  audio_default: boolean;
  announce: boolean;
  /** `short`, `long` or the own sentence; left out when the answers do not say. */
  wording?: string;
}

/**
 * The recording choice the answers hold, or `undefined` when the question was not answered (apply
 * must then not run). `announce` is true whenever audio recording is on, whatever the answers say.
 */
export function recordingFromAnswers(answers: Answers): RecordingChoice | undefined {
  const audio = answers[RECORDING_AUDIO_KEY];
  if (typeof audio !== 'boolean') return undefined;
  const chosen = given(answers, RECORDING_WORDING_KEY);
  const wording = chosen === 'own' ? given(answers, RECORDING_OWN_KEY) : chosen;
  return {
    audio_default: audio,
    announce: audio || answers[RECORDING_ANNOUNCE_KEY] !== false,
    ...(wording === '' ? {} : { wording }),
  };
}
