// Call recording (s1-recording-minimum, D26, D42): the per-receptionist default, the announcement,
// the caller's stop, the operator's stop and what each path records.
export {
  type AudioHandle,
  createRecordingControl,
  createRecordingSessions,
  type Later,
  type RecordingChange,
  type RecordingControlDeps,
  type RecordingFacts,
  type RecordingMode,
  type RecordingSessions,
  RecordingStopError,
  type ResumeResult,
  STOP_RETRY_MS,
} from './control.js';
export {
  announcedGreeting,
  type CallRecorder,
  createHostRecording,
  decideRecording,
  type HostRecording,
  type HostRecordingDeps,
  RECORDING_NOW,
  type RecordingAudio,
  RecordingNotChosenError,
  type SessionRecording,
  STOP_NOTICES,
} from './host.js';
export { createOperatorRecordingStop } from './operator.js';
export {
  createOperatorRecordingStart,
  type OperatorRecordingPort,
  type OperatorRecordingStartDeps,
  RecordingStartError,
  type RecordingStartRefusal,
} from './operator-start.js';
export {
  AUDIO_CAPABLE_CHANNELS,
  type CallRecording,
  callRecordingOf,
  RECORDING_PATH_STATEMENTS,
  RECORDING_PATHS_TEXT,
  type RecordingPath,
} from './paths.js';
export {
  RECORDING_QUESTION,
  type RecordingPolicy,
} from './policy.js';
export { BYTE_RANGE } from './range.js';
export {
  readRecordingPolicy,
  recordingDoctorFindings,
  recordingFinding,
  recordingPolicyOf,
} from './reader.js';
export { CallRecorderError } from './recorder-error.js';
export { detectStopRequest } from './stop-detector.js';
export { createTwilioRecorder } from './twilio-recorder.js';
export {
  type AnnouncedOpening,
  announceRecording,
  deniesRecording,
  LONG_WORDING,
  longIsAdded,
  OWN_WORDING_MAX,
  ownWordingProblem,
  parseWording,
  RECORDING_ANNOUNCEMENT,
  type RecordingWording,
  SHORT_ANNOUNCEMENT,
  SHORT_WORDING,
  saysRecorded,
  spokenOpening,
  standaloneAnnouncement,
  wordingKind,
} from './wording.js';
