// What each way of reaching a receptionist records (s1-recording-minimum, D26), stated plainly for
// the wizard, the doctor and the documentation. Audio is the carrier's service on the phone
// path and Cardea's own in a meeting (PANT-4250); every other path keeps a transcript and nothing else. No imports: the wizard's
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
  meeting: 'Meetings: written transcript only, unless you turn on recording for meetings. The Meetings page asks.',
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

/** The channels whose recording Cardea brings to this computer, deleting the carrier's copy. */
const KEPT_HERE: readonly string[] = ['channel.phone-plivo'];

/** The one way of running a phone call that hears a caller ask to stop, so the only one that records. */
const HEARS_STOP = 'voice_runtime.carrier_speech';

/** Whether the sound of a receptionist's phone calls can be recorded, and where it is kept (PANT-3736). */
export interface CallRecording {
  /** `not_this_company`: Cardea cannot record there. `not_this_way`: the voice runtime cannot. `no_phone`: no line. */
  possible: 'yes' | 'no_phone' | 'not_this_company' | 'not_this_way';
  kept: 'phone_company' | 'this_computer' | null;
}

export function callRecordingOf(channel: string | null, runtime: string | null): CallRecording {
  if (!channel?.startsWith('channel.phone-')) return { possible: 'no_phone', kept: null };
  if (!AUDIO_CAPABLE_CHANNELS.includes(channel)) return { possible: 'not_this_company', kept: null };
  const kept = KEPT_HERE.includes(channel) ? 'this_computer' : 'phone_company';
  return { possible: runtime === null || runtime === HEARS_STOP ? 'yes' : 'not_this_way', kept };
}

/**
 * Spoken before the greeting whenever audio is recorded. Fixed text: it names the phrase that
 * stops the recording, because the stop detector only knows a short list of phrases.
 */
export const RECORDING_ANNOUNCEMENT =
  'This call is being recorded. If you would rather it was not, say "stop recording" at any time.';
