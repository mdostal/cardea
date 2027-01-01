// The TwiML `channel.phone-twilio` answers with (s1-phone-twilio), built with the SDK's TwiML
// classes so every attribute value is escaped. Checked on 2026-12-12 against
//   https://www.twilio.com/docs/voice/twiml/connect/conversationrelay  (attributes, <Parameter>, the
//     <Connect action> callback with HandoffData)
//   https://www.twilio.com/docs/voice/twiml/dial     (answerOnBridge, timeout 5 to 600, action, DialCallStatus)
//   https://www.twilio.com/docs/voice/twiml/number   (`url`: TwiML run on the called party's leg before
//     the bridge; <Say>, <Play>, <Gather> and <Hangup> only)
//
// Trust rule: the only number in any of this is the one the caller of `dialOperator` passes, which
// the handlers take from the operator's settings and never from a request.
import twilio from 'twilio';

const { VoiceResponse } = twilio.twiml;

export type RelayMode = 'screen' | 'message_only';

export interface ConnectRelayInput {
  /** The `wss://` address of the relay route. */
  relayUrl: string;
  /** Where the carrier posts when the relay session ends (with the handoff data). */
  actionUrl: string;
  /** Spoken by the carrier as soon as the session opens; omitted when absent. */
  greeting?: string;
  /**
   * Everything up to the words that the call is recorded, when it is; `greeting` is then what follows. With
   * it the welcome cannot be talked over, so the caller hears the whole announcement before a turn.
   */
  recordingAnnouncement?: string;
  /** A BCP 47 tag for both speech directions; the carrier's default applies when absent. */
  language?: string;
  /** Whether the caller may talk over a reply. */
  interruptible: boolean;
  parameters: { mode: RelayMode };
  /**
   * Tones sent to the other end before the relay opens (a meeting's id and passcode): `0-9`, `*`, `#`,
   * `w` for half a second and `W` for one (https://www.twilio.com/docs/voice/twiml/play, 2026-12-13).
   */
  tones?: string;
}

/** `<Connect><ConversationRelay>`: the carrier opens the relay socket and turns speech into text turns. */
export function connectRelay(input: ConnectRelayInput): string {
  const response = new VoiceResponse();
  if (input.tones !== undefined) response.play({ digits: input.tones });
  const connect = response.connect({ action: input.actionUrl, method: 'POST' });
  const welcome = [input.recordingAnnouncement, input.greeting]
    .filter((line): line is string => line !== undefined && line.trim() !== '')
    .join(' ');
  const relay = connect.conversationRelay({
    url: input.relayUrl,
    ...(welcome === '' ? {} : { welcomeGreeting: welcome }),
    ...(input.recordingAnnouncement === undefined || input.recordingAnnouncement.trim() === ''
      ? {}
      : { welcomeGreetingInterruptible: 'none' }),
    ...(input.language === undefined ? {} : { language: input.language }),
    interruptible: input.interruptible ? 'any' : 'none',
    dtmfDetection: true,
    // Unfinished speech is reported too, with `last: false`: it never starts a turn, it only says that
    // the caller is still talking, so the silence limit does not cut them off.
    partialPrompts: true,
  });
  relay.parameter({ name: 'mode', value: input.parameters.mode });
  return response.toString();
}

/** The same relay, reopened after a failed forward: the conversation can only take a message. */
export function reconnectMessageOnly(input: Omit<ConnectRelayInput, 'parameters'>): string {
  return connectRelay({ ...input, parameters: { mode: 'message_only' } });
}

export interface DialOperatorInput {
  /** The operator's number, from the operator's settings only. */
  number: string;
  /** Shown to the operator; the carrier accepts only a number of the account. Absent: the caller's own. */
  callerId?: string;
  /** TwiML run on the operator's leg before the bridge; absent for a plain dial. */
  whisperUrl?: string;
  /** Where the carrier posts the dial status when the operator leg ends or never starts. */
  resultUrl: string;
  /** How long the operator's phone rings, 5 to 600 seconds. */
  timeoutSeconds: number;
  /** Fixed words for whoever is on the line already, before the operator's phone rings. */
  before?: string;
  /**
   * The inside assistant listening (s18-phone-sit-in): a real-time transcription of both tracks started on the
   * caller's call after `before` and before the dial, its events posted to `url`. Only on a carrier whose listening
   * proof passed. https://www.twilio.com/docs/voice/twiml/transcription (checked 2026-12-26).
   */
  transcription?: { url: string };
}

/**
 * A cold dial to the operator. `answerOnBridge` keeps the caller ringing until the operator's leg
 * is bridged, so an operator who does not accept the whisper never answers the caller's call.
 */
export function dialOperator(input: DialOperatorInput): string {
  const response = new VoiceResponse();
  if (input.before !== undefined) response.say(input.before);
  if (input.transcription !== undefined) {
    response.start().transcription({ statusCallbackUrl: input.transcription.url, track: 'both_tracks' });
  }
  const dial = response.dial({
    answerOnBridge: true,
    action: input.resultUrl,
    method: 'POST',
    timeout: Math.max(5, Math.min(600, Math.floor(input.timeoutSeconds))),
    ...(input.callerId === undefined ? {} : { callerId: input.callerId }),
  });
  dial.number(input.whisperUrl === undefined ? {} : { url: input.whisperUrl, method: 'POST' }, input.number);
  return response.toString();
}

export interface WhisperPromptInput {
  /** Where the pressed key is posted. */
  actionUrl: string;
  /** What the operator hears. Fixed text: it never carries anything the caller said. */
  line: string;
  /** Seconds to wait for the key. */
  timeoutSeconds: number;
}

/** The operator's leg: say the line, wait for one key; no key ends the leg, so the bridge never happens. */
export function whisperPrompt(input: WhisperPromptInput): string {
  const response = new VoiceResponse();
  response
    .gather({ numDigits: 1, action: input.actionUrl, method: 'POST', timeout: input.timeoutSeconds, input: ['dtmf'] })
    .say(input.line);
  response.hangup();
  return response.toString();
}

/**
 * `<Redirect>` to another receptionist's voice route on the same install (S13.20): the carrier posts
 * the same call there, signed again, and that route screens it as its own new call.
 * https://www.twilio.com/docs/voice/twiml/redirect (checked 2026-12-23).
 */
export function redirectTo(url: string): string {
  const response = new VoiceResponse();
  response.redirect({ method: 'POST' }, url);
  return response.toString();
}

/** An empty document: on the operator's leg it ends the whisper and lets the bridge proceed. */
export function proceed(): string {
  return new VoiceResponse().toString();
}

/** The busy line for a call over the cap: the call is refused with a busy signal and never answered. */
export function busyAndHangup(): string {
  const response = new VoiceResponse();
  response.reject({ reason: 'busy' });
  return response.toString();
}

export function hangup(): string {
  const response = new VoiceResponse();
  response.hangup();
  return response.toString();
}

/** One fixed line, then the call ends. */
export function sayAndHangup(line: string): string {
  const response = new VoiceResponse();
  response.say(line);
  response.hangup();
  return response.toString();
}
