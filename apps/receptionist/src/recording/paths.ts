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
  phone: 'Phone: the sound can be recorded, by your phone company.',
  browser_voice: 'Voice in the browser: written transcript only.',
  terminal: 'Typing at the terminal: written transcript only.',
  text: 'Text messages: written transcript only.',
  meeting: 'Meetings: written transcript only, unless you turn on recording for meetings.',
});

/** The statements, in the order the wizard shows them. */
export const RECORDING_PATHS_TEXT = [
  'What is kept:',
  ...(['phone', 'browser_voice', 'terminal', 'text', 'meeting'] as const).map(
    (path) => `- ${RECORDING_PATH_STATEMENTS[path]}`,
  ),
  'A caller can ask to stop the recording, and it stops. Nobody on a call can start it.',
].join('\n');

/** The channels whose carrier can record audio. Every other channel is transcript only. */
export const AUDIO_CAPABLE_CHANNELS: readonly string[] = Object.freeze(['channel.phone-twilio', 'channel.phone-plivo']);

/** The phone channels that can dial into a meeting and record it there. */
export const MEETING_AUDIO_CHANNELS: readonly string[] = Object.freeze(['channel.phone-twilio']);
