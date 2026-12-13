// Call recording (s1-recording-minimum, D26, D42): the per-receptionist default, the announcement,
// the caller's stop, the operator's stop and what each path records.

export { writeRecordingAudit } from './audit-rows.js';
export {
  type AudioHandle,
  type CarrierStop,
  carrierStopReporter,
  createRecordingControl,
  createRecordingSessions,
  type RecordingChange,
  type RecordingControlDeps,
  type RecordingFacts,
  type RecordingMode,
  type RecordingNotice,
  type RecordingSessions,
  RecordingStopError,
  type ResumeResult,
  STOP_RETRY_DELAYS_MS,
} from './control.js';
export {
  announcedGreeting,
  type CallRecorder,
  createHostRecording,
  decideRecording,
  type HostRecording,
  type HostRecordingDeps,
  RECORDING_ANNOUNCEMENT,
  RecordingNotChosenError,
  type SessionRecording,
  STOP_NOTICES,
  UNCONFIRMED_STOP_NOTICES,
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
  RECORDING_PATH_STATEMENTS,
  RECORDING_PATHS_TEXT,
  type RecordingPath,
} from './paths.js';
export {
  RECORDING_QUESTION,
  type RecordingPolicy,
} from './policy.js';
export {
  readRecordingPolicy,
  recordingDoctorFindings,
  recordingFinding,
  recordingPolicyOf,
} from './reader.js';
export { detectStopRequest } from './stop-detector.js';
export { CallRecorderError, createTwilioRecorder } from './twilio-recorder.js';
