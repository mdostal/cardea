// Joining a meeting by dialling in (j3-dial-in-join, meetings plan 4.3, D33): the meeting-join contract
// over the phone channel. `join` places one outbound call to the meeting's dial-in number; the carrier
// then runs the same speech relay as on an inbound call.
//
//   meeting-voice?leg=                 the bridge answered: the digits as tones, then the relay
//   relay (the channel's own route)    the settle gate, then the conversation the runner hands over
//   meeting-voice?leg=&step=relay-end  the relay session ended: a dial for a forward, or the call ends
//   meeting-voice?leg=&step=whisper    the operator's leg: "press 1 to join"
//   meeting-voice?leg=&step=dial-result the operator's leg ended, or never started
//   meeting-status?leg=                the call is over, or was never answered
//
// The leg table, the settle gate and the joiner itself are shared with every other carrier
// (../phone-meeting/legs.ts); this file answers Twilio's requests.
//
// Trust rules.
// - The number is checked again in the table, immediately before the call; the operator's number comes
//   from their settings, by id.
// - Every request is signed by the carrier, names a leg of this table in an address Cardea made, and
//   carries that leg's own call id. Anything else is `403` with no body and changes nothing.
import type { Clock } from '@cardea/conversation';
import type {
  ForwardTargetResolver,
  MeetingJoiner,
  MeetingRecorder,
  PublicRequest,
  PublicResponse,
  PublicSocket,
} from '../../../contracts/index.js';
import type { CallRecorder } from '../../../recording/host.js';
import { HandoffDataSchema } from '../../voice-runtime/carrier-speech/codec.js';
import type { CarrierSpeechRuntime } from '../../voice-runtime/carrier-speech/runtime.js';
import type { RelayTimers } from '../../voice-runtime/carrier-speech/session.js';
import { createLegTable, type Leg, type PhoneMeetingConfig, STEP_WINDOW_MS } from '../phone-meeting/legs.js';
import { bridgeTones, tonesMs } from '../phone-meeting/tones.js';
import type { PhoneCallReports } from './handlers.js';
import { createMeetingDialer, type MeetingDialAccount } from './meeting-dial.js';
import { type FormParams, formValue } from './signature.js';
import { connectRelay, dialOperator, hangup, proceed, whisperPrompt } from './twiml.js';

export { ANSWER_WINDOW_MS, BRIDGE_RING_SECONDS, CLOSING_WINDOW_MS } from '../phone-meeting/legs.js';
export { bridgeTones } from '../phone-meeting/tones.js';

/** The path suffixes of the two routes a join adds. */
export const MEETING_ROUTES = Object.freeze({ voice: 'meeting-voice', status: 'meeting-status' } as const);

/** Said to the meeting before the operator's phone rings. Fixed text. */
export const MEETING_FORWARD_LINE = 'I am calling them now, so that they can join this meeting. One moment, please.';
/** What the operator hears before they are put into the meeting. Fixed text. */
export const MEETING_WHISPER_LINE =
  'Your Cardea receptionist is in a meeting and is asking you to join it. Press 1 to join now.';

const OPERATOR_RING_SECONDS = 25;
const OPERATOR_KEY_SECONDS = 10;
const DIAL_WINDOW_MS = (OPERATOR_RING_SECONDS + 5 + OPERATOR_KEY_SECONDS + 20) * 1000;
/** The longest the operator can stay bridged: the carrier's default limit on a call's length. */
const BRIDGED_SECONDS = 4 * 60 * 60;

const REFUSED: PublicResponse = Object.freeze({ status: 403 });
const xml = (body: string): PublicResponse => ({
  status: 200,
  headers: { 'content-type': 'text/xml; charset=utf-8' },
  body,
});

/** What one receptionist's dial-in joins need. Absent, the channel joins no meeting. */
export interface MeetingDialConfig extends PhoneMeetingConfig {
  account: MeetingDialAccount;
  /** The carrier's call recording, for a receptionist whose meetings are recorded. */
  recorder?: Pick<CallRecorder, 'start' | 'stop'>;
}

export interface MeetingLegsDeps {
  config: MeetingDialConfig | undefined;
  /** The receptionist's own number, which every join calls from. */
  ownNumber: string | undefined;
  whisperAccept: boolean;
  runtime: CarrierSpeechRuntime;
  forwardTargets: ForwardTargetResolver;
  clock: Clock;
  timers: RelayTimers;
  language?: string;
  interruptible: boolean;
  /** The form and the public address of a request the carrier signed, or undefined. */
  authenticate(req: PublicRequest): Promise<{ params: FormParams; base: string } | undefined>;
  publicBase(): Promise<string | undefined>;
  hookUrl(base: string, routeId: string, suffix: string): string;
  relayUrl(base: string, routeId: string): string;
  /** True once the channel takes nothing new. */
  refusing(): boolean;
  /** A leg was added or is over. */
  changed(): void;
  /** Says which keys (a leg id, a call id) this channel instance answers for. */
  claim(key: string): void;
  unclaim(key: string): void;
  /** Remembers a leg that is over, for a request of it that comes late. */
  ended(legId: string, callSid: string): void;
  hasEnded(legId: string, callSid: string): boolean;
  warn(error: unknown, msg: string): void;
  reports?: PhoneCallReports;
}

export interface MeetingLegs extends MeetingJoiner {
  readonly http: Readonly<Record<string, (req: PublicRequest) => Promise<PublicResponse>>>;
  /** Takes a relay socket whose first frame named a call of this table. False when it is none. */
  takeRelay(
    callSid: string,
    socket: PublicSocket,
    setupText: string,
    hand: (cb: (text: string) => void) => void,
  ): boolean;
  active(): number;
  /** Resolves when every leg is over. */
  settled(): Promise<void>;
  /** Ends every leg now. */
  stop(): Promise<void>;
}

export function createMeetingLegs(deps: MeetingLegsDeps): MeetingLegs {
  const { config, clock } = deps;
  const dialer = config === undefined ? undefined : createMeetingDialer(config.account);
  const table = createLegTable({
    config,
    dialer,
    ownNumber: deps.ownNumber,
    runtime: deps.runtime,
    clock,
    timers: deps.timers,
    async addresses(leg) {
      const [base, routeId] = await Promise.all([deps.publicBase(), config?.routeId()]);
      if (base === undefined || routeId === undefined) return undefined;
      return {
        answerUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.voice),
        statusUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.status),
      };
    },
    lineGone: 'ended',
    endsWithStream: false,
    forwards: true,
    refusing: deps.refusing,
    changed: deps.changed,
    claim: deps.claim,
    unclaim: deps.unclaim,
    ended: deps.ended,
    warn: deps.warn,
    ...(deps.reports === undefined ? {} : { reports: deps.reports }),
  });
  const { byMeeting, finish, known, within } = table;

  // --- the carrier's requests --------------------------------------------------------

  function stepUrl(leg: { id: string }, base: string, routeId: string, suffix: string, step?: string): string {
    return `${deps.hookUrl(base, routeId, suffix)}?leg=${leg.id}${step === undefined ? '' : `&step=${step}`}`;
  }

  const relayBody = (leg: Leg, base: string, routeId: string, tones?: string): string =>
    connectRelay({
      ...(tones === undefined ? {} : { tones }),
      relayUrl: deps.relayUrl(base, routeId),
      actionUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.voice, 'relay-end'),
      ...(deps.language === undefined ? {} : { language: deps.language }),
      interruptible: deps.interruptible,
      parameters: { mode: tones === undefined ? 'message_only' : 'screen' },
    });

  /** The leg a signed request is about: the address names the leg, the form that leg's own call. */
  const legOf = (req: PublicRequest, params: FormParams): Leg | 'gone' | undefined => {
    const id = new URLSearchParams(req.query).get('leg') ?? '';
    const sid = formValue(params, 'CallSid');
    const leg = table.legs.get(id);
    if (leg === undefined) return sid !== undefined && deps.hasEnded(id, sid) ? 'gone' : undefined;
    // The carrier can ask before its answer to the placing request was read: then the request names the call.
    if (leg.callId === undefined && leg.phase === 'calling' && sid !== undefined && /^[\w-]{1,64}$/.test(sid)) {
      known(leg, sid);
    }
    return sid !== undefined && leg.callId === sid ? leg : undefined;
  };

  const answered = (leg: Leg, base: string, routeId: string): PublicResponse => {
    if (leg.phase !== 'calling') return xml(leg.replay?.step === 'answer' ? leg.replay.body : hangup());
    const tones = bridgeTones(leg.target.dialIn?.digits ?? '');
    leg.phase = 'digits';
    within(leg, tonesMs(tones) + STEP_WINDOW_MS);
    const body = relayBody(leg, base, routeId, tones);
    leg.replay = { step: 'answer', body };
    return xml(body);
  };

  /** Opens the relay again after a forward nobody took, so that a message can be left. */
  const reopen = (leg: Leg, base: string, routeId: string, step: string): PublicResponse => {
    leg.phase = 'fallback_wait';
    within(leg, STEP_WINDOW_MS);
    const body = relayBody(leg, base, routeId);
    leg.replay = { step, body };
    return xml(body);
  };

  const relayEnded = async (leg: Leg, params: FormParams, base: string, routeId: string): Promise<PublicResponse> => {
    if (leg.replay?.step === 'relay-end' && (leg.phase === 'dialing' || leg.phase === 'fallback_wait')) {
      return xml(leg.replay.body);
    }
    if (leg.phase !== 'handoff') {
      // `closing`: the last words were said. Anything else: the relay failed under a running meeting.
      const gaveUp = leg.phase !== 'closing';
      void finish(leg, { hangUp: false, ...(gaveUp ? { signal: 'lost' as const } : {}) });
      return xml(hangup());
    }
    // The target is the engine's own outcome, as the runner read it; the posted data must agree with it.
    let posted: unknown;
    try {
      posted = JSON.parse(formValue(params, 'HandoffData') ?? '');
    } catch {
      posted = undefined;
    }
    const handoff = HandoffDataSchema.safeParse(posted);
    const wanted = leg.forward?.targetId;
    const agreed =
      wanted !== undefined &&
      leg.end?.handoff?.targetId === wanted &&
      handoff.success &&
      handoff.data.kind === 'forward' &&
      handoff.data.targetId === wanted;
    const operator = agreed ? await deps.forwardTargets.resolve(wanted).catch(() => undefined) : undefined;
    if (leg.phase !== 'handoff') return xml(hangup());
    if (operator === undefined) return reopen(leg, base, routeId, 'relay-end');

    leg.phase = 'dialing';
    within(leg, DIAL_WINDOW_MS);
    const body = dialOperator({
      before: MEETING_FORWARD_LINE,
      number: operator.e164,
      ...(deps.ownNumber === undefined ? {} : { callerId: deps.ownNumber }),
      ...(deps.whisperAccept ? { whisperUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.voice, 'whisper') } : {}),
      resultUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.voice, 'dial-result'),
      timeoutSeconds: OPERATOR_RING_SECONDS,
    });
    leg.replay = { step: 'relay-end', body };
    return xml(body);
  };

  /** The operator is in the meeting on this leg: it now lasts as long as they stay. */
  const bridge = (leg: Leg): void => {
    leg.phase = 'bridged';
    within(leg, BRIDGED_SECONDS * 1000);
    const { callId } = leg;
    if (callId !== undefined) {
      const limit = Math.ceil((clock.now() - leg.placedAt) / 1000) + BRIDGED_SECONDS;
      dialer
        ?.extend(callId, limit)
        .catch((error: unknown) => deps.warn(error, 'the time limit of a call was not raised'));
    }
    // `over` is put in by the forward itself.
    leg.forward?.settle({ reached: 'yes', over: Promise.resolve() });
  };

  const whisper = (leg: Leg, params: FormParams, base: string, routeId: string): PublicResponse => {
    const digits = formValue(params, 'Digits');
    if (leg.phase === 'bridged' && digits === '1') return xml(proceed());
    if (!deps.whisperAccept || leg.phase !== 'dialing') return xml(hangup());
    if (digits === undefined) {
      return xml(
        whisperPrompt({
          actionUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.voice, 'whisper'),
          line: MEETING_WHISPER_LINE,
          timeoutSeconds: OPERATOR_KEY_SECONDS,
        }),
      );
    }
    if (digits !== '1') return xml(hangup());
    bridge(leg);
    return xml(proceed());
  };

  const dialResult = (leg: Leg, params: FormParams, base: string, routeId: string): PublicResponse => {
    if (leg.phase === 'fallback_wait' && leg.replay?.step === 'dial-result') return xml(leg.replay.body);
    const status = formValue(params, 'DialCallStatus');
    const plainDial = !deps.whisperAccept && (status === 'completed' || status === 'answered');
    if (leg.phase === 'dialing' && plainDial) bridge(leg);
    if (leg.phase === 'bridged') {
      // The operator hung up: the receptionist's leg ends with them.
      void finish(leg, { hangUp: false });
      return xml(hangup());
    }
    if (leg.phase !== 'dialing' || formValue(params, 'CallStatus') === 'completed') {
      void finish(leg, { hangUp: false, signal: 'ended' });
      return xml(hangup());
    }
    return reopen(leg, base, routeId, 'dial-result');
  };

  const voice = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await deps.authenticate(req);
    if (auth === undefined) return REFUSED;
    const step = new URLSearchParams(req.query).get('step');
    if (step === 'whisper') {
      // The operator's leg is a call of its own; the carrier names the meeting's as its parent.
      const leg = table.legs.get(new URLSearchParams(req.query).get('leg') ?? '');
      const parent = formValue(auth.params, 'ParentCallSid');
      if (leg === undefined || (parent !== undefined && parent !== leg.callId)) return xml(hangup());
      return whisper(leg, auth.params, auth.base, req.routeId);
    }
    const leg = legOf(req, auth.params);
    if (leg === 'gone') return xml(hangup());
    if (leg === undefined) return REFUSED;
    switch (step) {
      case null:
        return answered(leg, auth.base, req.routeId);
      case 'relay-end':
        return relayEnded(leg, auth.params, auth.base, req.routeId);
      case 'dial-result':
        return dialResult(leg, auth.params, auth.base, req.routeId);
      default:
        return REFUSED;
    }
  };

  const status = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await deps.authenticate(req);
    if (auth === undefined) return REFUSED;
    const leg = legOf(req, auth.params);
    if (leg === 'gone') return { status: 204 };
    if (leg === undefined) return REFUSED;
    switch (formValue(auth.params, 'CallStatus')) {
      case 'completed':
      case 'busy':
      case 'no-answer':
      case 'failed':
      case 'canceled':
        // Before the join this is `unreachable`, whatever the carrier calls it; after it, the meeting's end.
        void finish(leg, { hangUp: false, ...(leg.phase === 'closing' ? {} : { signal: 'ended' as const }) });
        break;
      default:
        break;
    }
    return { status: 204 };
  };

  /** Records the call a meeting is on. The call is remembered by its recording: it can end before the stop. */
  const recorded = new Map<string, string>();
  const recorder = config?.recorder;
  const meetingRecorder: MeetingRecorder | undefined = recorder && {
    async start(meetingId) {
      const callId = byMeeting(meetingId)?.callId;
      if (callId === undefined) throw new Error('there is no call to this meeting to record');
      const started = await recorder.start(callId);
      recorded.set(started.recordingId, callId);
      return started;
    },
    async stop(_meetingId, recordingId) {
      const callId = recorded.get(recordingId);
      if (callId === undefined) return;
      await recorder.stop(callId, recordingId);
      recorded.delete(recordingId);
    },
  };

  return {
    ...table.joiner,
    ...(meetingRecorder === undefined ? {} : { recorder: meetingRecorder }),
    http: Object.freeze({ [MEETING_ROUTES.voice]: voice, [MEETING_ROUTES.status]: status }),
    takeRelay(callSid, socket, setupText, hand) {
      const leg = [...table.legs.values()].find((candidate) => candidate.callId === callSid);
      if (leg === undefined) return false;
      table.open(leg, socket, setupText, hand);
      return true;
    },
    active: table.active,
    settled: table.settled,
    stop: table.stop,
  };
}
