// The wizard's recording step (D26, B6.19): whether call audio is recorded is asked outright. The
// suggested answer, "record", is preselected at the prompt, but there is no silent default: a scripted
// run that leaves the answer out is refused, naming the field. While audio recording is on, callers
// are always told; `announce` cannot be false then.
import type { Answers } from '@cardea/conversation';
import { RECORDING_PATHS_TEXT } from '../../recording/paths.js';
import type { CoreWizardStep } from '../plan.js';

export const RECORDING_STEP_ID = 'recording';
export const RECORDING_AUDIO_KEY = 'recording.audio_default';
export const RECORDING_ANNOUNCE_KEY = 'recording.announce';

/** The consent and retention reminder, shown with the question. */
export const RECORDING_REMINDER = [
  RECORDING_PATHS_TEXT,
  'Consent: many places require that everyone on a call is told it is recorded, and some require',
  'that they agree. Cardea announces the recording to every caller while audio recording is on;',
  'check the rules where you and your callers are.',
  'Retention: audio recordings are kept by your phone carrier, under your own account, and',
  'transcripts stay on this machine, until you delete them. Decide how long you keep them and',
  'delete what you no longer need.',
  'Changing this later is a protected change: it needs your confirmation and is audited.',
].join('\n');

const ANNOUNCE_RULE = `${RECORDING_ANNOUNCE_KEY} cannot be false while audio recording is on: callers are always told when a call is recorded.`;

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
  ],
  check(answers) {
    return answers[RECORDING_AUDIO_KEY] === true && answers[RECORDING_ANNOUNCE_KEY] === false
      ? ANNOUNCE_RULE
      : undefined;
  },
};

/** The recording choice to store. */
export interface RecordingChoice {
  audio_default: boolean;
  announce: boolean;
}

/**
 * The recording choice the answers hold, or `undefined` when the question was not answered (apply
 * must then not run). `announce` is true whenever audio recording is on, whatever the answers say.
 */
export function recordingFromAnswers(answers: Answers): RecordingChoice | undefined {
  const audio = answers[RECORDING_AUDIO_KEY];
  if (typeof audio !== 'boolean') return undefined;
  return { audio_default: audio, announce: audio || answers[RECORDING_ANNOUNCE_KEY] !== false };
}
