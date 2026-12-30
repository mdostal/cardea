// Shared with the call host. Keep the settings service and storage on the reader side.
/** A receptionist's recording choice. `audioDefault` is null until the operator has answered the question. */
export interface RecordingPolicy {
  audioDefault: boolean | null;
  announce: boolean;
  /** How callers are told (wording.ts); absent, in the long sentence. */
  wording?: string;
  perCallOverride: boolean;
}

/** The question the setup wizard asks, as its recording step words it, and the setting behind it. */
export const RECORDING_QUESTION = Object.freeze({
  step: 'Call recording',
  question: 'Record call audio?',
  setting: 'recording.audio_default',
});

/** Why a receptionist whose recording question is unanswered takes no call, and how to answer it. */
export function recordingNotChosen(receptionist: string): { message: string; fix: string } {
  return {
    message: `${receptionist}: call recording has not been chosen, so this receptionist takes no call. The setup wizard's "${RECORDING_QUESTION.step}" step asks "${RECORDING_QUESTION.question}" and it has not been answered.`,
    fix: `Run the setup wizard for ${receptionist}, or cardea settings set ${receptionist} ${RECORDING_QUESTION.setting} true (record) or false (do not record).`,
  };
}
