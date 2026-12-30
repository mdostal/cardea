// The wizard's recording step (D26, B6.19): whether call audio is recorded is asked outright. The
// suggested answer, "record", is preselected at the prompt, but there is no silent default: a scripted
// run that leaves the answer out is refused, naming the field. While audio recording is on, callers
// are always told; `announce` cannot be false then.
import type { Answers } from '@cardea/conversation';
import { MEETING_AUDIO_LINE } from '../../meetings/behaviour/lines.js';
import { RECORDING_ANNOUNCEMENT } from '../../recording/host.js';
import { RECORDING_PATHS_TEXT } from '../../recording/paths.js';
import type { CoreWizardStep } from '../plan.js';

export const RECORDING_STEP_ID = 'recording';
export const RECORDING_AUDIO_KEY = 'recording.audio_default';
export const RECORDING_ANNOUNCE_KEY = 'recording.announce';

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
  `When audio is recorded, callers hear: "${RECORDING_ANNOUNCEMENT}"`,
  'Patient or client details: a recording can hold them. If your work has rules on that, do not record unless they allow it.',
  'Where it stays: the transcript on this machine. The recording is with your phone company, or on this machine when that is Plivo. You can delete both, and the sound is deleted after 30 days unless you change that.',
  'Cost: your phone company may charge for recording a call and for keeping it.',
  'Consent: in some places callers must agree to a recording first. Check the rules where you and your callers are.',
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
