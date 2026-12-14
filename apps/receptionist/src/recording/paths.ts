// What each way of reaching a receptionist records (s1-recording-minimum, D26), stated plainly for
// the wizard, the doctor and the documentation. Audio is the carrier's service and exists on the
// phone path only; every other path keeps a transcript and nothing else. No imports: the wizard's
// recording step reads this text.

/**
 * `text` is every text channel (c4-channel-message-contract): never audio capable. `meeting` is a
 * meeting the receptionist joined (j3-meeting-join-contract): notes as for a call, audio only when
 * the meeting setting allows it and the joiner can record.
 */
export type RecordingPath = 'phone' | 'browser_voice' | 'terminal' | 'text' | 'meeting';

export const RECORDING_PATH_STATEMENTS: Readonly<Record<RecordingPath, string>> = Object.freeze({
  phone: 'Phone: audio can be recorded through the carrier.',
  browser_voice: 'Browser voice: transcript only.',
  terminal: 'Terminal: transcript only.',
  text: 'Text channels: transcript only.',
  meeting: 'Meetings: transcript only, unless audio is turned on for meetings and the way in can record it.',
});

/** The statements, in the order the wizard shows them. */
export const RECORDING_PATHS_TEXT = [
  'What is recorded, by how a caller reaches the receptionist:',
  ...(['phone', 'browser_voice', 'terminal', 'text', 'meeting'] as const).map(
    (path) => `- ${RECORDING_PATH_STATEMENTS[path]}`,
  ),
  'A caller can ask for recording to stop and it stops; nobody on a call can start it or change this setting.',
].join('\n');

/** The channels whose carrier can record audio. Every other channel is transcript only. */
export const AUDIO_CAPABLE_CHANNELS: readonly string[] = Object.freeze(['channel.phone-twilio']);
