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
// Trust rules.
// - The number is checked against the number policy here too, immediately before the call: this is the
//   last code before money is spent. Nothing else in a join decides a number; the operator's comes
//   from their settings, by id.
// - Every request is signed by the carrier, names a leg of this table in an address Cardea made, and
//   carries that leg's own call id. Anything else is `403` with no body and changes nothing.
// - The bridge is a machine. Until the gate has settled nothing heard is a turn and nothing is spoken;
//   after it, what the bridge says is still never a turn.
// - Results and reports hold enums and ids. The number, the digits and the carrier's text are in no
//   log line, event or error.
import type { Clock, ContactRef } from '@cardea/conversation';
import {
  DIAL_DIGITS_PATTERN,
  type ForwardTargetResolver,
  type JoinRequest,
  type JoinResult,
  type LeaveReason,
  type LiveConversation,
  type MeetingForward,
  type MeetingJoiner,
  type MeetingJoinTarget,
  type MeetingMedia,
  type MeetingRecorder,
  type MeetingStateSignal,
  type PublicRequest,
  type PublicResponse,
  type PublicSocket,
} from '../../../contracts/index.js';
import { newOpaqueId } from '../../../log/audit.js';
import { allowed } from '../../../meetings/invite/number-policy.js';
import type { CallRecorder } from '../../../recording/host.js';
import { decodeInbound, HandoffDataSchema } from '../../voice-runtime/carrier-speech/codec.js';
import type { CarrierSpeechRuntime } from '../../voice-runtime/carrier-speech/runtime.js';
import type { RelayEnd, RelaySocket, RelayTimers } from '../../voice-runtime/carrier-speech/session.js';
import type { PhoneCallReports } from './handlers.js';
import { createMeetingDialer, type MeetingDialAccount } from './meeting-dial.js';
import { bridgePrompt, isBridgeSpeech } from './meeting-phrases.js';
import { type FormParams, formValue } from './signature.js';
import { connectRelay, dialOperator, hangup, proceed, whisperPrompt } from './twiml.js';

/** The path suffixes of the two routes a join adds. */
export const MEETING_ROUTES = Object.freeze({ voice: 'meeting-voice', status: 'meeting-status' } as const);

/** Said to the meeting before the operator's phone rings. Fixed text. */
export const MEETING_FORWARD_LINE = 'I am calling them now, so that they can join this meeting. One moment, please.';
/** What the operator hears before they are put into the meeting. Fixed text. */
export const MEETING_WHISPER_LINE =
  'Your Cardea receptionist is in a meeting and is asking you to join it. Press 1 to join now.';

/** How long the bridge's phone rings. */
export const BRIDGE_RING_SECONDS = 30;
/** How long a placed call may go unanswered and unreported: the ring, the carrier's margin and the webhook. */
export const ANSWER_WINDOW_MS = (BRIDGE_RING_SECONDS + 5 + 15) * 1000;
/** How long the carrier has to take any other next step. */
const STEP_WINDOW_MS = 30_000;
/** How long the runner has to hand over the conversation once joined. */
const ATTACH_WINDOW_MS = 30_000;
/** How long the closing words may take once the conversation has ended by itself. */
export const CLOSING_WINDOW_MS = 15_000;
const OPERATOR_RING_SECONDS = 25;
const OPERATOR_KEY_SECONDS = 10;
const DIAL_WINDOW_MS = (OPERATOR_RING_SECONDS + 5 + OPERATOR_KEY_SECONDS + 20) * 1000;
/** The longest the operator can stay bridged: the carrier's default limit on a call's length. */
const BRIDGED_SECONDS = 4 * 60 * 60;
/** Added to the carrier's own time limit, so it never ends a meeting before the receptionist does. */
const LIMIT_MARGIN_SECONDS = 60;
const TICK_MS = 500;

const WS_POLICY_VIOLATION = 1008;
const REFUSED: PublicResponse = Object.freeze({ status: 403 });
const xml = (body: string): PublicResponse => ({
  status: 200,
  headers: { 'content-type': 'text/xml; charset=utf-8' },
  body,
});

/** What one receptionist's dial-in joins need. Absent, the channel joins no meeting. */
export interface MeetingDialConfig {
  account: MeetingDialAccount;
  /** The public route id of this receptionist's phone channel. */
  routeId(): Promise<string | undefined>;
  /** The countries a dial-in number may be in, ISO 3166 alpha-2. */
  allowedCountries: readonly string[];
  /** `meetings.max_minutes`, `meetings.admit_wait_seconds` and `meetings.dial_in.settle_seconds`. */
  maxMinutes: number;
  admitWaitSeconds: number;
  settleSeconds: number;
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

type Phase =
  | 'calling' // placed, not answered
  | 'digits' // answered: the tones are being sent
  | 'settling' // the relay is open; the bridge may still refuse
  | 'joined' // let in; waiting for the runner's conversation
  | 'talking'
  | 'handoff' // the session ended; the carrier's next request decides
  | 'dialing'
  | 'bridged'
  | 'fallback_wait' // the relay is opened again, to take a message
  | 'closing' // the conversation is over and its last words are being spoken
  | 'over';

interface Relay {
  socket: PublicSocket;
  /** The carrier's first frame, which the speech runtime reads too. */
  setupText: string;
  /** Gets every later frame; before it is set, the settle gate reads them. */
  deliver?: (text: string) => void;
}

interface Leg {
  readonly id: string;
  readonly meetingId: string;
  readonly target: MeetingJoinTarget;
  readonly placedAt: number;
  phase: Phase;
  callSid?: string;
  deadline?: number;
  /** When the bridge is taken to have let the receptionist in. */
  settleAt?: number;
  waiting: boolean;
  onWaiting(): void;
  settle(result: JoinResult): void;
  relay?: Relay;
  sessionId?: string;
  end?: RelayEnd;
  forward?: { targetId: string; number?: string; settle(result: MeetingForward): void; overNow(): void };
  /** The answer that put the leg in its phase, for a repeated delivery of the same step. */
  replay?: { step: string; body: string };
  signal?: MeetingStateSignal;
  onState?: (signal: MeetingStateSignal) => void;
  hangUp?: Promise<void>;
  readonly placed: Promise<void>;
  readonly done: Promise<void>;
  over(): void;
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

/** The tones of a dial-in, as the carrier writes them: a comma is the two seconds a phone waits for one. */
export function bridgeTones(digits: string): string {
  // A second first: the bridge has just answered.
  return `W${digits.replaceAll(',', 'WW')}`;
}

/** How long the carrier takes to send `tones`: half a second for a tone or a `w`, one for a `W`. */
function tonesMs(tones: string): number {
  return [...tones].reduce((ms, tone) => ms + (tone === 'W' ? 1000 : 500), 0);
}

export function createMeetingLegs(deps: MeetingLegsDeps): MeetingLegs {
  const { config, clock, runtime } = deps;
  const legs = new Map<string, Leg>();
  /** The legs in the table, and those whose call is just being ended. */
  const open = new Set<Leg>();
  const dialer = config === undefined ? undefined : createMeetingDialer(config.account);
  let ticker: unknown;

  const byMeeting = (meetingId: string) => [...open].find((leg) => leg.meetingId === meetingId);
  const within = (leg: Leg, ms: number): void => {
    leg.deadline = clock.now() + ms;
  };

  /** Why this target is not called from here, or undefined. Offline. */
  const refusal = (target: MeetingJoinTarget): 'number_not_allowed' | 'bad_target' | undefined => {
    // The digits end up in what the carrier is told to send: checked again here, as the number is.
    if (target.dialIn === undefined || !DIAL_DIGITS_PATTERN.test(target.dialIn.digits)) return 'bad_target';
    if (config === undefined || !allowed(target.dialIn.e164, config.allowedCountries).allowed) {
      return 'number_not_allowed';
    }
    return undefined;
  };

  // --- ending a leg ------------------------------------------------------------

  const report = (leg: Leg, signal: MeetingStateSignal): void => {
    if (leg.signal !== undefined) return;
    leg.signal = signal;
    leg.onState?.(signal);
  };

  /** Ends the carrier's call, once. Waits for a call that is just being placed. */
  const hangUpCall = (leg: Leg): Promise<void> => {
    leg.hangUp ??= (async () => {
      await leg.placed;
      if (leg.callSid === undefined) return;
      await dialer?.hangUp(leg.callSid);
    })().catch((error) => deps.warn(error, 'a call to a meeting could not be ended; its time limit ends it'));
    return leg.hangUp;
  };

  /** The leg is over: whoever waits for anything of it is told, and it leaves the table. */
  const finish = (
    leg: Leg,
    how: { result?: JoinResult; signal?: MeetingStateSignal; hangUp: boolean },
  ): Promise<void> => {
    if (leg.phase !== 'over') {
      leg.phase = 'over';
      leg.deadline = undefined;
      leg.settleAt = undefined;
      leg.settle(how.result ?? { state: 'failed', reason: 'unreachable' });
      leg.forward?.settle({ reached: 'no' });
      leg.forward?.overNow();
      if (leg.sessionId !== undefined) void runtime.terminate(leg.sessionId, 'meeting_left').catch(() => {});
      else if (leg.relay?.socket.isOpen()) leg.relay.socket.close(1000);
      legs.delete(leg.id);
      deps.unclaim(leg.id);
      if (leg.callSid !== undefined) deps.unclaim(leg.callSid);
      // A late request of it gets a quiet end, not an error the meeting would hear.
      if (leg.callSid !== undefined) deps.ended(leg.id, leg.callSid);
      if (how.signal !== undefined) report(leg, how.signal);
      tend();
      const hung = how.hangUp ? hangUpCall(leg) : Promise.resolve();
      void hung.then(() => {
        open.delete(leg);
        leg.over();
        deps.changed();
      });
      return hung;
    }
    return leg.hangUp ?? Promise.resolve();
  };

  const tick = (): void => {
    const now = clock.now();
    for (const leg of [...legs.values()]) {
      if (leg.settleAt !== undefined && leg.settleAt <= now) {
        letIn(leg);
      } else if (leg.deadline !== undefined && leg.deadline <= now) {
        void finish(leg, {
          hangUp: true,
          ...(leg.phase === 'closing' ? {} : { signal: leg.phase === 'bridged' ? 'ended' : 'lost' }),
        });
      }
    }
  };

  function tend(): void {
    if (legs.size > 0 && ticker === undefined) ticker = deps.timers.setInterval(tick, TICK_MS);
    else if (legs.size === 0 && ticker !== undefined) {
      deps.timers.clearInterval(ticker);
      ticker = undefined;
    }
  }

  // --- the settle gate -----------------------------------------------------------

  const letIn = (leg: Leg): void => {
    if (leg.phase !== 'settling') return;
    leg.phase = 'joined';
    leg.settleAt = undefined;
    within(leg, ATTACH_WINDOW_MS);
    leg.settle({ state: 'joined', media: mediaOf(leg) });
  };

  /** One frame the bridge's side sent before the runner handed over a conversation. */
  const gate = (leg: Leg, text: string): void => {
    if (leg.phase !== 'settling') return;
    const decoded = decodeInbound(text);
    if (!decoded.ok || decoded.message.type !== 'prompt' || !decoded.message.last) return;
    const heard = decoded.message.voicePrompt;
    if (heard.trim() === '') return;
    switch (bridgePrompt(leg.target.platform, heard)) {
      case 'bad_target':
        void finish(leg, { result: { state: 'failed', reason: 'bad_target' }, hangUp: true });
        return;
      case 'locked':
        void finish(leg, { result: { state: 'refused', reason: 'locked' }, hangUp: true });
        return;
      case 'waiting':
        leg.waiting = true;
        leg.settleAt = undefined;
        leg.onWaiting();
        return;
      case 'notice':
        return;
      default:
        // Let in: the bridge says so, or somebody speaks. Before any waiting the time decides alone.
        if (leg.waiting) letIn(leg);
    }
  };

  // --- the conversation ------------------------------------------------------------

  /** The relay as the speech runtime gets it: what the bridge itself says never reaches it. */
  const guestSocket = (leg: Leg, relay: Relay): RelaySocket => ({
    onMessage(cb) {
      relay.deliver = (text) => {
        const decoded = decodeInbound(text);
        if (
          decoded.ok &&
          decoded.message.type === 'prompt' &&
          isBridgeSpeech(leg.target.platform, decoded.message.voicePrompt)
        ) {
          return;
        }
        cb(text);
      };
      cb(relay.setupText);
    },
    onClose: (cb) => relay.socket.onClose(cb),
    send: (text) => relay.socket.send(text),
    close: (code) => relay.socket.close(code),
    isOpen: () => relay.socket.isOpen(),
  });

  const sessionEnded = (leg: Leg, end: RelayEnd): void => {
    leg.sessionId = undefined;
    leg.end = end;
    if (leg.phase === 'over') return;
    if (end.by === 'caller') {
      // The line went: the bridge hung up, or the meeting put the receptionist out.
      void finish(leg, { signal: 'ended', hangUp: true });
      return;
    }
    // The carrier asks next what to do with the call.
    if (leg.phase === 'talking') {
      leg.phase = end.handoff?.kind === 'forward' ? 'handoff' : 'closing';
      within(leg, end.handoff?.kind === 'forward' ? STEP_WINDOW_MS : CLOSING_WINDOW_MS);
    }
  };

  /** Says a line now; the last one ends the session, and the carrier then says it and asks what is next. */
  const sayLine = async (leg: Leg, text: string, last: boolean): Promise<void> => {
    const { sessionId } = leg;
    if (leg.phase !== 'talking' || sessionId === undefined) throw new Error('nobody in the meeting can hear this now');
    if (!last) {
      const session = runtime.session(sessionId);
      if (session === undefined) throw new Error('the call to the meeting is over');
      session.speak(text);
      return;
    }
    await runtime.terminate(sessionId, 'meeting_left', { speak: text });
  };

  const attach = async (leg: Leg, conversation: LiveConversation, contact: ContactRef): Promise<void> => {
    const relay = leg.relay;
    if (leg.phase !== 'joined' || relay === undefined || !relay.socket.isOpen()) {
      throw new Error('the call to the meeting is over');
    }
    const { sessionId, openingLine } = conversation;
    runtime.bindSocket(sessionId, guestSocket(leg, relay));
    await runtime.attach({
      sessionId,
      contact,
      // The line is spoken below and timed there; on an inbound call the carrier speaks it.
      conversation: { ...conversation, openingLine: undefined },
      onEvent: (event) => deps.reports?.runtime(sessionId, event),
    });
    const session = runtime.session(sessionId);
    if (session === undefined) throw new Error('the call to the meeting is over');
    leg.phase = 'talking';
    leg.deadline = undefined;
    leg.sessionId = sessionId;
    leg.end = undefined;
    void session.done.then((end) => sessionEnded(leg, end));
    if (openingLine !== undefined && openingLine !== '') session.speak(openingLine);
  };

  const bringIn = (leg: Leg, targetId: string): Promise<MeetingForward> => {
    if (leg.phase === 'over' || leg.forward !== undefined) return Promise.resolve({ reached: 'no' });
    return new Promise<MeetingForward>((resolve) => {
      let overNow: () => void = () => {};
      const over = new Promise<void>((done) => {
        overNow = done;
      });
      let settled = false;
      leg.forward = {
        targetId,
        overNow,
        settle(result) {
          if (settled) return;
          settled = true;
          resolve(result.reached === 'yes' ? { reached: 'yes', over } : result);
        },
      };
    });
  };

  function mediaOf(leg: Leg): MeetingMedia {
    return {
      kind: 'runtime',
      onState(cb) {
        leg.onState = cb;
        if (leg.signal !== undefined) cb(leg.signal);
      },
      attach: (conversation, contact) => attach(leg, conversation, contact),
      speak: (text, opts) => sayLine(leg, text, opts?.last === true),
      forward: (targetId) => bringIn(leg, targetId),
      close: () => finish(leg, { hangUp: true }),
    };
  }

  // --- the carrier's requests --------------------------------------------------------

  const stepUrl = (leg: Leg, base: string, routeId: string, suffix: string, step?: string): string =>
    `${deps.hookUrl(base, routeId, suffix)}?leg=${leg.id}${step === undefined ? '' : `&step=${step}`}`;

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
    const leg = legs.get(id);
    if (leg === undefined) return sid !== undefined && deps.hasEnded(id, sid) ? 'gone' : undefined;
    // The carrier can ask before its answer to the placing request was read: then the request names the call.
    if (leg.callSid === undefined && leg.phase === 'calling' && sid !== undefined && /^[\w-]{1,64}$/.test(sid)) {
      known(leg, sid);
    }
    return sid !== undefined && leg.callSid === sid ? leg : undefined;
  };

  const known = (leg: Leg, callSid: string): void => {
    leg.callSid = callSid;
    deps.claim(callSid);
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
    const { callSid } = leg;
    if (callSid !== undefined) {
      const limit = Math.ceil((clock.now() - leg.placedAt) / 1000) + BRIDGED_SECONDS;
      dialer?.extend(callSid, limit).catch((error) => deps.warn(error, 'the time limit of a call was not raised'));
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
      const leg = legs.get(new URLSearchParams(req.query).get('leg') ?? '');
      const parent = formValue(auth.params, 'ParentCallSid');
      if (leg === undefined || (parent !== undefined && parent !== leg.callSid)) return xml(hangup());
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

  // --- the joiner ------------------------------------------------------------------------

  const join = async ({ meetingId, target, signal, onWaiting }: JoinRequest): Promise<JoinResult> => {
    if (config === undefined || dialer === undefined || deps.ownNumber === undefined || deps.refusing()) {
      return { state: 'failed', reason: 'provider_error' };
    }
    const why = refusal(target);
    if (why === 'number_not_allowed') return { state: 'refused', reason: 'number_not_allowed' };
    if (why !== undefined || target.dialIn === undefined) return { state: 'failed', reason: 'bad_target' };
    const [base, routeId] = await Promise.all([deps.publicBase(), config.routeId()]);
    if (base === undefined || routeId === undefined) return { state: 'failed', reason: 'provider_error' };
    if (signal.aborted) return { state: 'refused', reason: 'not_admitted' };
    if (byMeeting(meetingId) !== undefined) return { state: 'failed', reason: 'provider_error' };

    return new Promise<JoinResult>((resolve) => {
      let overDone: () => void = () => {};
      const done = new Promise<void>((over) => {
        overDone = over;
      });
      let placedNow: () => void = () => {};
      const placed = new Promise<void>((settled) => {
        placedNow = settled;
      });
      const leave = (): void => {
        if (leg.phase === 'over') return;
        void finish(leg, { result: { state: 'refused', reason: 'not_admitted' }, hangUp: true });
      };
      const leg: Leg = {
        id: newOpaqueId(),
        meetingId,
        target,
        placedAt: clock.now(),
        phase: 'calling',
        waiting: false,
        onWaiting,
        settle(result) {
          signal.removeEventListener('abort', leave);
          resolve(result);
        },
        placed,
        done,
        over: overDone,
      };
      within(leg, ANSWER_WINDOW_MS);
      legs.set(leg.id, leg);
      open.add(leg);
      deps.claim(leg.id);
      deps.changed();
      tend();
      signal.addEventListener('abort', leave, { once: true });
      dialer
        .place({
          to: target.dialIn?.e164 as string,
          from: deps.ownNumber as string,
          answerUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.voice),
          statusUrl: stepUrl(leg, base, routeId, MEETING_ROUTES.status),
          ringSeconds: BRIDGE_RING_SECONDS,
          limitSeconds: config.maxMinutes * 60 + config.admitWaitSeconds + LIMIT_MARGIN_SECONDS,
        })
        .then(
          (callSid) => {
            if (leg.phase === 'over') leg.callSid ??= callSid;
            else if (leg.callSid === undefined) known(leg, callSid);
            if (leg.phase === 'over') deps.ended(leg.id, leg.callSid ?? callSid);
          },
          (error) => {
            deps.warn(error, 'a call to a meeting could not be started');
            void finish(leg, { result: { state: 'failed', reason: 'provider_error' }, hangUp: false });
          },
        )
        .finally(placedNow);
    });
  };

  /** Records the call a meeting is on. The call is remembered by its recording: it can end before the stop. */
  const recorded = new Map<string, string>();
  const recorder = config?.recorder;
  const meetingRecorder: MeetingRecorder | undefined = recorder && {
    async start(meetingId) {
      const callSid = byMeeting(meetingId)?.callSid;
      if (callSid === undefined) throw new Error('there is no call to this meeting to record');
      const started = await recorder.start(callSid);
      recorded.set(started.recordingId, callSid);
      return started;
    },
    async stop(_meetingId, recordingId) {
      const callSid = recorded.get(recordingId);
      if (callSid === undefined) return;
      await recorder.stop(callSid, recordingId);
      recorded.delete(recordingId);
    },
  };

  return {
    ...(meetingRecorder === undefined ? {} : { recorder: meetingRecorder }),
    abilities: Object.freeze({ can_wait: true, labels_speakers: false, reports_participants: false }),
    canJoin: (target) => config !== undefined && deps.ownNumber !== undefined && refusal(target) === undefined,
    join,

    async leave(meetingId: string, reason: LeaveReason) {
      const leg = byMeeting(meetingId);
      if (leg === undefined) return;
      // The last words are still being spoken: the carrier asks what is next once they were.
      const byItself = reason === 'outcome' || reason === 'asked_to_leave';
      if (leg.phase === 'closing' || (byItself && leg.phase === 'talking')) {
        leg.phase = 'closing';
        within(leg, CLOSING_WINDOW_MS);
        await leg.done;
        return;
      }
      await finish(leg, { hangUp: true });
    },

    http: Object.freeze({ [MEETING_ROUTES.voice]: voice, [MEETING_ROUTES.status]: status }),

    takeRelay(callSid, socket, setupText, hand) {
      const leg = [...legs.values()].find((candidate) => candidate.callSid === callSid);
      if (leg === undefined) return false;
      if (leg.phase !== 'digits' && leg.phase !== 'fallback_wait') {
        socket.close(WS_POLICY_VIOLATION);
        return true;
      }
      const relay: Relay = { socket, setupText };
      leg.relay = relay;
      leg.replay = undefined;
      const first = leg.phase === 'digits';
      leg.deadline = undefined;
      let opening = true;
      hand((text) => {
        // The first frame is the setup, kept above for the speech runtime.
        if (opening) opening = false;
        else if (relay.deliver !== undefined) relay.deliver(text);
        else gate(leg, text);
      });
      socket.onClose(() => {
        if (leg.relay !== relay || leg.sessionId !== undefined || leg.phase === 'over') return;
        // With a conversation the session reports this; before one, the line simply went.
        if (leg.phase === 'settling' || leg.phase === 'joined') void finish(leg, { signal: 'ended', hangUp: true });
      });
      if (first) {
        // The relay opens once the last tone was sent: the gate counts from here.
        leg.phase = 'settling';
        leg.settleAt = clock.now() + (config?.settleSeconds ?? 0) * 1000;
      } else {
        leg.phase = 'joined';
        within(leg, ATTACH_WINDOW_MS);
        leg.forward?.settle({ reached: 'no' });
      }
      return true;
    },

    active: () => open.size,
    async settled() {
      while (open.size > 0) await Promise.all([...open].map((leg) => leg.done));
    },
    async stop() {
      for (const leg of [...legs.values()]) void finish(leg, { signal: 'lost', hangUp: true });
      await Promise.all([...open].map((leg) => leg.done));
    },
  };
}
