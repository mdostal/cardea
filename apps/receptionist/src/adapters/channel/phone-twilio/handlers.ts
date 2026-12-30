// The request handlers of `channel.phone-twilio` (s1-phone-twilio, D35, D42): plain functions over
// `PublicRequest` and `PublicSocket`, so they are tested with a fake carrier and no network.
//
//   voice        the carrier's "a call comes in" webhook: answers with the relay TwiML, or busy
//   relay        the carrier's WebSocket: one engine conversation through the carrier-speech runtime
//   action       posted when the relay session ends: a dial for a forward, otherwise the call ends
//   whisper      run on the operator's leg before the bridge: "press 1 to accept"
//   dial-result  posted when the operator's leg ends or never starts: done, or back to the relay
//                in message-only mode
//   companion    the transcription events of a forwarded call the inside assistant listens to
//                (s18-phone-sit-in): final lines go to its private notes while the operator is on the call
//
// Trust rules.
// - Every request is authenticated first: the carrier's signature over the URL Cardea gave the
//   carrier and the posted form. A refusal is `403` with no body, creates nothing and logs nothing.
//   The relay socket is closed before a single message is read unless its handshake was signed.
// - Everything a request holds is data. The caller's number becomes an opaque contact id and is not
//   kept; nothing the caller says reaches a dial; nothing here speaks or logs a number.
// - The number dialled is resolved from the operator's settings (`ForwardTargetResolver`) by the id
//   the engine's own outcome holds, or the configured id the operator chose (`forwardNow`). The posted handoff data must be valid and agree with that
//   outcome; it never supplies the target.
// - A forward that fails, is declined or cannot be judged ends in taking a message.
//
// One call is one entry in the table below, from the voice webhook until the carrier's last word on
// it. The table is this adapter instance's, so the cap is per receptionist. A call the carrier stops
// reporting on is released by the sweep when its deadline passes.
import type { Clock, ContactRef } from '@cardea/conversation';
import { callerNumberOf, type PhoneEnds } from '../../../contracts/caller-number.js';
import {
  type ConversationHost,
  deriveContactId,
  type EndHow,
  type ForwardResult,
  type ForwardTargetResolver,
  type LiveChannelAdapter,
  type LiveConversation,
  type MessageAfterForward,
  type NumberCheck,
  OPERATOR_ENDED,
  type PublicHttpHandler,
  type PublicRequest,
  type PublicResponse,
  type PublicSocket,
  type ResolvedTarget,
  type RouteHandlers,
  type RuntimeEvent,
} from '../../../contracts/index.js';
import { listedNameOf } from '../../../contracts/listed-name.js';
import type { PhoneCompanion } from '../../../phone/companion-phone.js';
import { JOIN_KEY, whisperLine } from '../../../phone/connect-whisper.js';
import { publicRoutePath } from '../../../public/route-grammar.js';
import type { AnnouncedOpening } from '../../../recording/wording.js';
import { decodeInbound, HandoffDataSchema } from '../../voice-runtime/carrier-speech/codec.js';
import type { CarrierSpeechRuntime } from '../../voice-runtime/carrier-speech/runtime.js';
import type { RelayEnd, RelayLog, RelaySocket, RelayTimers } from '../../voice-runtime/carrier-speech/session.js';
import { twilioNumberCheck } from '../number-check.js';
import { createMeetingLegs, type MeetingDialConfig, type MeetingLegs } from './meeting.js';
import { type CallOwner, type CallOwners, createCallOwners } from './owners.js';
import type { PhoneTwilioSettings } from './settings.js';
import {
  type FormParams,
  formValue,
  parseFormBody,
  SIGNATURE_HEADER,
  SIGNATURE_SETTINGS_HEADER,
  verifyTwilioRequest,
} from './signature.js';
import {
  busyAndHangup,
  connectRelay,
  dialOperator,
  hangup,
  proceed,
  type RelayMode,
  redirectTo,
  sayAndHangup,
  whisperPrompt,
} from './twiml.js';

/** The path suffixes of the routes; the descriptor's templates are built from the same list. */
export const PHONE_ROUTES = Object.freeze({
  voice: 'voice',
  action: 'action',
  whisper: 'whisper',
  dialResult: 'dial-result',
  relay: 'relay',
  companion: 'companion',
} as const);

/** The key the operator presses to take a forwarded call. */
export const ACCEPT_DIGIT = JOIN_KEY;

/** What the operator hears before a forwarded call is connected. Fixed: nothing the caller said is in it. */
/** What the receptionist says to the operator's forwarding test call before hanging up. */
export const FORWARD_TEST_LINE = 'Forwarding test received. Goodbye.';

/** Spoken when the carrier reports that the relay session failed. */
export const TROUBLE_LINE = 'Sorry, something went wrong on our side. Please call again later. Goodbye.';

/** The attestation value that makes a caller number `carrier_attested`: full attestation that passed. */
export const VERIFIED_ATTESTATION = 'TN-Validation-Passed-A';

/** How long the operator's phone rings. */
export const DIAL_TIMEOUT_SECONDS = 25;
/** How long the operator has to press the key once the whisper plays. */
export const WHISPER_TIMEOUT_SECONDS = 10;

/** How long the carrier has to take the next step (open the relay, post the handoff) before the call is released. */
export const STEP_WINDOW_MS = 30_000;
/** How the operator is rung: how long one phone rings, and whether the next is tried when nobody takes the call. */
export interface PutThrough {
  ringSeconds: number;
  next: boolean;
}
/** What the operator chose; as before when it cannot be read, since a caller is waiting. */
export const putThroughNow = async (from: { putThrough?(): Promise<PutThrough> }): Promise<PutThrough> =>
  (await from.putThrough?.().catch(() => undefined)) ?? { ringSeconds: DIAL_TIMEOUT_SECONDS, next: false };
/** How long a dial may stay unanswered and unreported: ring time, the carrier's own margin and the whisper. */
export const dialWindowMs = (ringSeconds: number): number => (ringSeconds + 5 + WHISPER_TIMEOUT_SECONDS + 20) * 1000;
/** The longest a bridged call is held in the table: the carrier's default limit on a call's length. */
export const BRIDGED_WINDOW_MS = 4 * 60 * 60 * 1000;
/** How often the table is swept while it holds a call. */
export const SWEEP_MS = 1000;

const WS_POLICY_VIOLATION = 1008;
const WS_INTERNAL_ERROR = 1011;
const WS_TRY_AGAIN_LATER = 1013;
const MAX_BUFFERED_FRAMES = 32;

// The carrier's call id as this module accepts it: it is used as a key and in a signed query string.
const CALL_SID = /^[A-Za-z0-9_-]{1,64}$/;

const REFUSED: PublicResponse = Object.freeze({ status: 403 });
/** The answer to a status event: received, nothing to do. */
const EMPTY: PublicResponse = Object.freeze({ status: 204 });

/** The longest transcript line handed to the inside assistant. */
const COMPANION_LINE_MAX = 2_000;

const xml = (body: string): PublicResponse => ({
  status: 200,
  headers: { 'content-type': 'text/xml; charset=utf-8' },
  body,
});

/** A phone channel failure the caller of `forward` can tell apart. */
export class PhoneChannelError extends Error {
  override readonly name = 'PhoneChannelError';
  constructor(
    readonly kind: 'unsupported' | 'no_call' | 'unknown_target',
    message: string,
  ) {
    super(message);
  }
}

/**
 * The caller as a contact. The id is an HMAC of the normalised number under the receptionist's
 * salt, so the number is not in it. A withheld or unreadable number gets an id of its own per call:
 * two anonymous callers are never one contact. `carrier_attested` needs a request whose signature
 * was checked, a readable number and the carrier's passed full attestation; everything else, the
 * attestation being absent included, is `claimed`. A carrier with its own words for the check passes
 * `numberCheck` instead, and only `verified` attests (PANT-3622).
 */
export function phoneContact(input: {
  salt: string;
  from: string | undefined;
  stirVerstat: string | undefined;
  numberCheck?: NumberCheck;
  signatureValid: boolean;
  callSid: string;
}): ContactRef {
  const e164 = callerNumberOf(input.from) ?? undefined;
  const passed =
    input.numberCheck === undefined ? input.stirVerstat === VERIFIED_ATTESTATION : input.numberCheck === 'verified';
  const attested = input.signatureValid === true && e164 !== undefined && passed;
  return Object.freeze({
    contactId: deriveContactId(input.salt, 'phone', e164 ?? `anonymous:${input.callSid}`),
    assurance: attested ? 'carrier_attested' : 'claimed',
  });
}

/**
 * What the channel reports of the steps only it sees, for whoever follows calls live: ids and closed
 * words, never a number. A reporter must not throw.
 */
export interface PhoneCallReports {
  /** The operator's phone is being dialled for this session. */
  forwardAttempted(sessionId: string, targetId: string, by: 'model' | 'operator'): void;
  forwardResult(sessionId: string, targetId: string, reached: 'yes' | 'no'): void;
  /** A signal of the speech runtime. */
  runtime(sessionId: string, event: RuntimeEvent): void;
}

export interface PhoneCallDeps {
  settings: PhoneTwilioSettings;
  /** The carrier account's auth token, read at the moment of each check. */
  authToken(): Promise<string | undefined>;
  /** The public https address the carrier reaches Cardea at (the install setting `public_base_url`). */
  publicBaseUrl(): Promise<string | undefined>;
  /** The receptionist's contact-id salt. */
  contactSalt(): Promise<string>;
  /** The contact a caller's derived id belongs to (knowledge/contact-links.ts); absent, itself. */
  resolveContact?(contactId: string): Promise<string>;
  forwardTargets: ForwardTargetResolver;
  /** How long one phone rings and whether the next is tried when nobody answers (PANT-3738); absent, 25 and no. */
  putThrough?(): Promise<PutThrough>;
  /**
   * The line the carrier speaks as the relay opens; `undefined` for a silent start. `contact` is the caller, so
   * a role with several assistants greets with the one this call is picked for (PANT-3386).
   */
  openingLine(mode: RelayMode, contact?: ContactRef, why?: 'no_line'): Promise<string | undefined>;
  /**
   * The first words of a new call while audio is recorded (s1-recording-minimum): the announcement, in the
   * wording chosen, with the greeting (PANT-4294); `undefined` when the greeting is said as it is. A rejection means the
   * receptionist's recording question is unanswered: the call is refused with a busy signal and
   * never answered. Absent, nothing is announced.
   */
  recordingAnnouncement?(
    channelSessionRef: string,
    greeting: string | undefined,
    contact?: ContactRef,
  ): Promise<AnnouncedOpening | undefined>;
  /**
   * The caller has heard the announcement of this call (by the channel's own reference): recording may start. With
   * `heard` false the words made no sound or were not played to their end, and it may not.
   */
  recordingAnnounced?(channelSessionRef: string, heard?: boolean): void;
  /** The call is about to ring the operator: its recording ends first. */
  recordingLeaves?(channelSessionRef: string): Promise<void>;
  /**
   * Whether this call is the operator's forwarding test of an old line coming back through it
   * (s11-one-phone): `from` is the caller, `forwardedFrom` the number that forwarded it when the
   * carrier says. Records it and resolves true only then; any other call is screened as usual.
   */
  forwardTestArrived?(call: { from: string | undefined; forwardedFrom?: string | undefined }): Promise<boolean>;
  /**
   * A new call was answered busy and never reached a conversation (PANT-3654): it is stored as a missed call and
   * the operator is told. The number goes with it only to be stored (PANT-3747). Never awaited by the answer; absent, nothing is kept.
   */
  missed?(call: { callId: string; contactId: string; ends?: PhoneEnds }): Promise<void>;
  /**
   * A finished call whose callback did not say whether the number was checked (PANT-4167): the carrier's record of
   * the call is read instead. It only fills in what the operator sees; the conversation is over. Never awaited.
   */
  lateCheck?(call: { callId: string; carrierCallId: string }): void;
  /**
   * The install desk's answer for a new call on the install line (S13.20, D103): the route id of the
   * receptionist that answers it, or `undefined` when this receptionist answers it itself. It sees ids
   * and the carrier's assurance only, never the number, and must resolve within its own budget.
   * Absent, every call is this receptionist's (single-owner mode).
   */
  deskAnswer?(call: {
    callSid: string;
    contactId: string;
    assurance: ContactRef['assurance'];
  }): Promise<string | undefined>;
  runtime: CarrierSpeechRuntime;
  /** The conversation host, once the channel runs. */
  host(): ConversationHost | undefined;
  clock: Clock;
  timers: RelayTimers;
  /** A BCP 47 tag for the carrier's speech; the carrier's default when absent. */
  language?: string;
  interruptible?: boolean;
  /** Receives failures, never request content. */
  log?: RelayLog;
  reports?: PhoneCallReports;
  /** What joining a meeting by its dial-in number needs; absent, the channel joins none. */
  meetings?: MeetingDialConfig;
  /** The calls of this receptionist's other channel instances, shared by all of them. */
  owners?: CallOwners;
  /**
   * The inside assistant on forwarded calls (s18-phone-sit-in): it decides per call whether the caller hears the
   * notice and the call is transcribed. Absent, no forwarded call has one.
   */
  companion?: PhoneCompanion;
}

type Phase = 'answered' | 'talking' | 'handoff' | 'dialing' | 'bridged' | 'fallback_wait' | 'fallback' | 'ending';

interface PendingForward {
  target: ResolvedTarget;
  accepted: boolean;
  settle(reached: 'yes' | 'no'): void;
}

interface Call {
  readonly callSid: string;
  readonly contact: ContactRef;
  /** What the phone network said of the caller's number (PANT-3622). */
  readonly numberCheck: NumberCheck;
  /** The name the number is listed under, set only when the number's name lookup is on (PANT-3641). */
  readonly listedName?: string;
  /** Both numbers of the call, for the operator's record only (PANT-3747). */
  readonly ends: PhoneEnds;
  phase: Phase;
  /** When the sweep gives up on the carrier's next step; absent while a conversation runs. */
  deadline?: number;
  /** The screening conversation; its `finish` records the call's one outcome. */
  live?: LiveConversation;
  /** The message-only conversation after a failed forward; its message is folded into `live`'s finish. */
  fallback?: LiveConversation;
  /** The runtime session attached to the open relay socket, if any. */
  sessionId?: string;
  forward?: PendingForward;
  /** The carrier reported the whole call over while its session still ran: the caller hung up. */
  callOver?: boolean;
  /** The configured target the operator put the call through to; it then stands in for the engine's outcome. */
  operatorTarget?: string;
  /** The answer to the webhook that put the call in its current phase, for a repeated delivery. */
  replay?: { suffix: string; body: string };
  finishing?: Promise<void>;
  readonly done: Promise<void>;
  release(): void;
}

export interface PhoneCalls {
  readonly routeHandlers: RouteHandlers;
  /** Joining meetings by their dial-in number. */
  readonly meetings: Pick<MeetingLegs, 'abilities' | 'canJoin' | 'join' | 'leave' | 'recorder'>;
  forward: LiveChannelAdapter['forward'];
  forwardNow: NonNullable<LiveChannelAdapter['forwardNow']>;
  /** Calls in the table now, and calls to meetings. */
  activeCalls(): number;
  /** Refuses new calls from now on and returns at once; the calls in the table go on. */
  refuse(): void;
  /** Refuses new calls and resolves when every call in the table has ended. */
  drain(): Promise<void>;
  /** Ends every call now; for a listener that is going away, when no webhook can arrive any more. */
  stop(): Promise<void>;
}

const quiet: RelayLog = { warn: () => {} };

function headerValue(req: PublicRequest, name: string): string | string[] | undefined {
  return Object.hasOwn(req.headers, name) ? req.headers[name] : undefined;
}

/** The public base address without a trailing slash, or `undefined` unless it is a plain https address. */
function httpsBase(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const base = value.trim().replace(/\/+$/, '');
  return /^https:\/\/[^/?#\s]+(\/[^?#\s]*)?$/.test(base) ? base : undefined;
}

/** Where this call goes: the operator's choice, or the engine's own outcome. Always a configured id, never posted data. */
function forwardTargetOf(call: Call): string | undefined {
  if (call.operatorTarget !== undefined) return call.operatorTarget;
  const action = call.live?.outcome()?.action;
  return action?.type === 'forward' ? action.targetId : undefined;
}

/** The result of this call's dial, saying when the operator decided it. */
function forwardResultOf(call: Call, targetId: string, reached: 'yes' | 'no'): ForwardResult {
  return {
    targetId,
    mode: 'cold',
    reached,
    ...(call.operatorTarget === undefined ? {} : { by: 'operator' as const }),
  };
}

export function createPhoneCalls(deps: PhoneCallDeps): PhoneCalls {
  const { settings, runtime, clock } = deps;
  const log = deps.log ?? quiet;
  const interruptible = deps.interruptible ?? true;
  const calls = new Map<string, Call>();
  const waitingSockets = new Set<{ socket: PublicSocket; deadline: number }>();
  let draining = false;
  const owners = deps.owners ?? createCallOwners();
  let sweeper: unknown;
  let letRuntimeGo: (() => void) | undefined;

  const warn = (error: unknown, msg: string): void => {
    log.warn({ err: error instanceof Error ? error.message : String(error) }, msg);
  };

  // --- the table -------------------------------------------------------------

  const tend = (): void => {
    const busy = calls.size > 0 || waitingSockets.size > 0;
    if (busy && sweeper === undefined) {
      sweeper = deps.timers.setInterval(sweep, SWEEP_MS);
    } else if (!busy && sweeper !== undefined) {
      deps.timers.clearInterval(sweeper);
      sweeper = undefined;
    }
    // While a call is up the speech runtime must take its next session, also when it is being replaced.
    const inUse = calls.size > 0 || meetings.active() > 0;
    if (inUse && letRuntimeGo === undefined) letRuntimeGo = runtime.hold();
    else if (!inUse && letRuntimeGo !== undefined) {
      letRuntimeGo();
      letRuntimeGo = undefined;
    }
  };

  const admit = (
    callSid: string,
    contact: ContactRef,
    numberCheck: NumberCheck,
    ends: PhoneEnds,
    listedName?: string,
  ): Call => {
    let resolveDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const call: Call = {
      callSid,
      contact,
      numberCheck,
      ends,
      ...(listedName === undefined ? {} : { listedName }),
      phase: 'answered',
      deadline: clock.now() + STEP_WINDOW_MS,
      done,
      release() {
        if (calls.get(callSid) === call) calls.delete(callSid);
        deps.companion?.ended(callSid);
        owners.release(callSid, self);
        call.deadline = undefined;
        resolveDone();
        tend();
      },
    };
    calls.set(callSid, call);
    owners.claim(callSid, self);
    tend();
    return call;
  };

  /** Records the call's one outcome through the screening conversation. Runs once per call. */
  const finish = (call: Call, how: EndHow): Promise<void> => {
    call.finishing ??= (async () => {
      try {
        await call.live?.finish(how);
      } catch (error) {
        warn(error, 'recording a call outcome failed');
      }
    })();
    return call.finishing;
  };

  const failedForward = (call: Call, messageAfter?: MessageAfterForward): EndHow => ({
    by: 'forward_result',
    result: forwardResultOf(call, forwardTargetOf(call) ?? '', 'no'),
    ...(messageAfter === undefined ? {} : { messageAfter }),
  });

  const endCall = async (call: Call, how: EndHow): Promise<void> => {
    call.phase = 'ending';
    call.deadline = undefined;
    call.forward?.settle('no');
    await finish(call, how);
    call.release();
  };

  /** The carrier went quiet on a call: record what is known and let it go. */
  const expire = async (call: Call): Promise<void> => {
    switch (call.phase) {
      case 'answered':
        call.release();
        return;
      case 'bridged':
        call.deadline = undefined;
        await call.finishing;
        call.release();
        return;
      case 'handoff':
      case 'dialing':
      case 'fallback_wait':
        await endCall(call, failedForward(call));
        return;
      default:
        // A running conversation ends itself through the engine's limits.
        return;
    }
  };

  function sweep(): void {
    const now = clock.now();
    for (const waiting of [...waitingSockets]) {
      if (waiting.deadline > now) continue;
      waitingSockets.delete(waiting);
      if (waiting.socket.isOpen()) waiting.socket.close(WS_POLICY_VIOLATION);
    }
    for (const call of [...calls.values()]) {
      if (call.deadline !== undefined && call.deadline <= now) {
        void expire(call).catch((error) => warn(error, 'releasing a call failed'));
      }
    }
    tend();
  }

  // --- authentication and addresses ------------------------------------------

  /** The posted form of an authenticated carrier request, or `undefined` for anything else. */
  const authenticate = async (req: PublicRequest): Promise<{ params: FormParams; base: string } | undefined> => {
    try {
      const [token, address] = await Promise.all([deps.authToken(), deps.publicBaseUrl()]);
      const base = httpsBase(address);
      if (token === undefined || token === '' || base === undefined) return undefined;
      if (req.method !== 'POST' || req.rawBody === undefined) return undefined;
      const type = headerValue(req, 'content-type');
      if (typeof type !== 'string' || !type.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
        return undefined;
      }
      const params = parseFormBody(req.rawBody);
      const verified = verifyTwilioRequest({
        url: `${base}${req.path}${req.query === '' ? '' : `?${req.query}`}`,
        params,
        signatureHeader: headerValue(req, SIGNATURE_HEADER),
        settingsHeader: headerValue(req, SIGNATURE_SETTINGS_HEADER),
        authToken: token,
      });
      return verified ? { params, base } : undefined;
    } catch (error) {
      warn(error, 'a carrier request could not be checked');
      return undefined;
    }
  };

  const hookUrl = (base: string, routeId: string, suffix: string): string =>
    `${base}${publicRoutePath('http', routeId, suffix)}`;
  const relayUrl = (base: string, routeId: string): string =>
    `${base.replace(/^https:/, 'wss:')}${publicRoutePath('ws', routeId, PHONE_ROUTES.relay)}`;

  const relayTwiml = (
    base: string,
    routeId: string,
    mode: RelayMode,
    greeting: string | undefined,
    recordingAnnouncement?: string,
  ): string =>
    connectRelay({
      relayUrl: relayUrl(base, routeId),
      actionUrl: hookUrl(base, routeId, PHONE_ROUTES.action),
      ...(greeting === undefined ? {} : { greeting }),
      ...(recordingAnnouncement === undefined ? {} : { recordingAnnouncement }),
      ...(deps.language === undefined ? {} : { language: deps.language }),
      interruptible,
      parameters: { mode },
    });

  const callOf = (params: FormParams): Call | undefined => {
    const callSid = formValue(params, 'CallSid');
    return callSid === undefined ? undefined : calls.get(callSid);
  };

  // --- voice -----------------------------------------------------------------

  /** A new call answered busy: refused, and kept as a missed call (PANT-3654). */
  const busyMissed = (callId: string, contactId: string, ends: PhoneEnds): PublicResponse => {
    void deps.missed?.({ callId, contactId, ends }).catch((error) => warn(error, 'a busy call was not kept as missed'));
    return xml(busyAndHangup());
  };

  const voice = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await authenticate(req);
    if (auth === undefined) return REFUSED;
    sweep();
    const callSid = formValue(auth.params, 'CallSid');
    if (callSid === undefined || !CALL_SID.test(callSid)) return xml(busyAndHangup());

    const known = calls.get(callSid);
    // The carrier delivered the same webhook again: the same answer, and still one call.
    if (known?.phase === 'answered' && known.replay?.suffix === PHONE_ROUTES.voice) return xml(known.replay.body);
    if (known !== undefined) return xml(busyAndHangup());

    // The operator's forwarding test of an old line, come back through it (s11-one-phone).
    if (deps.forwardTestArrived !== undefined) {
      const test = await deps
        .forwardTestArrived({
          from: formValue(auth.params, 'From'),
          forwardedFrom: formValue(auth.params, 'ForwardedFrom'),
        })
        .catch(() => false);
      if (test) return xml(sayAndHangup(FORWARD_TEST_LINE));
    }

    const stirVerstat = formValue(auth.params, 'StirVerstat');
    const numberCheck = twilioNumberCheck(stirVerstat, log);
    // Sent only for a number with `VoiceCallerIdLookup` on (PANT-3641): outside text, for the operator only.
    const listedName = listedNameOf(formValue(auth.params, 'CallerName'));
    const caller = phoneContact({
      salt: await deps.contactSalt(),
      from: formValue(auth.params, 'From'),
      stirVerstat,
      signatureValid: true,
      callSid,
    });
    const to = callerNumberOf(formValue(auth.params, 'To'));
    const ends: PhoneEnds = {
      from: callerNumberOf(formValue(auth.params, 'From')),
      ...(to === null ? {} : { to }),
    };
    // The id may be another contact's; the assurance stays what this call's own carrier says.
    const contactId = (await deps.resolveContact?.(caller.contactId)) ?? caller.contactId;
    const contact: ContactRef = Object.freeze({ contactId, assurance: caller.assurance });
    // The install desk may give this call to another receptionist: the carrier is redirected to that
    // receptionist's own voice route, which checks the signature again and applies its own recording
    // notice, consent and cap. A repeated webhook gets the same answer from the desk's stored decision.
    if (deps.deskAnswer !== undefined) {
      const routeId = await deps.deskAnswer({ callSid, contactId, assurance: caller.assurance }).catch((error) => {
        warn(error, 'the desk could not answer for a call; this receptionist answers it');
        return undefined;
      });
      if (routeId !== undefined && routeId !== req.routeId) {
        return xml(redirectTo(hookUrl(auth.base, routeId, PHONE_ROUTES.voice)));
      }
    }
    // The announcement is said once, as the call is answered; the reopened relay after a failed
    // forward does not repeat it.
    let greeting: string | undefined;
    let announced: AnnouncedOpening | undefined;
    try {
      greeting = await deps.openingLine('screen', contact);
      announced = await deps.recordingAnnouncement?.(callSid, greeting, contact);
    } catch (error) {
      warn(error, 'a call was refused: its first words or the recording choice could not be read');
      return busyMissed(callSid, contactId, ends);
    }
    const body =
      announced === undefined
        ? relayTwiml(auth.base, req.routeId, 'screen', greeting)
        : relayTwiml(auth.base, req.routeId, 'screen', announced.greeting, announced.announcement);

    // Checked and taken in one step, after the last wait, so simultaneous calls cannot pass the cap together.
    if (draining || deps.host() === undefined || calls.has(callSid) || calls.size >= settings.maxConcurrentCalls) {
      return busyMissed(callSid, contactId, ends);
    }
    const call = admit(callSid, contact, numberCheck, ends, listedName);
    call.replay = { suffix: PHONE_ROUTES.voice, body };
    return xml(body);
  };

  // --- relay -----------------------------------------------------------------

  const onRelayEnd = async (call: Call, mode: RelayMode, end: RelayEnd): Promise<void> => {
    call.sessionId = undefined;
    if (mode === 'message_only') {
      const left = call.fallback?.messageLeft?.();
      // Its message goes into the screening conversation's outcome; it is never finished itself.
      const how: EndHow = end.reasonCode === OPERATOR_ENDED ? { by: 'operator_ended' } : { by: 'engine' };
      call.fallback?.discard?.(how);
      if (how.by === 'operator_ended') return endCall(call, how);
      await endCall(call, failedForward(call, left));
      return;
    }
    if (end.by === 'caller' || call.callOver === true) {
      await endCall(call, { by: 'caller_hung_up' });
      return;
    }
    if (end.handoff?.kind === 'forward' && forwardTargetOf(call) !== undefined) {
      // The carrier posts the handoff next; the dial is decided there.
      call.phase = 'handoff';
      call.deadline = clock.now() + STEP_WINDOW_MS;
      return;
    }
    await endCall(call, { by: end.by === 'error' ? 'our_failure' : 'engine' });
  };

  /** Starts the conversation for a relay socket whose first frame was `setupText`. */
  const startSession = async (
    socket: PublicSocket,
    setupText: string,
    hand: (deliver: (text: string) => void) => void,
  ): Promise<void> => {
    const decoded = decodeInbound(setupText);
    if (decoded.ok && decoded.message.type === 'setup') {
      const { callSid } = decoded.message;
      const owner = owners.of(callSid);
      if (owner !== undefined && owner !== self) return owner.relay(socket, setupText, hand);
      if (meetings.takeRelay(callSid, socket, setupText, hand)) return;
    }
    const call = decoded.ok && decoded.message.type === 'setup' ? calls.get(decoded.message.callSid) : undefined;
    const host = deps.host();
    if (call === undefined || host === undefined || (call.phase !== 'answered' && call.phase !== 'fallback_wait')) {
      socket.close(WS_POLICY_VIOLATION);
      return;
    }
    // The mode is the table's, never the socket's: only a failed forward opens a message-only session.
    const mode: RelayMode = call.phase === 'fallback_wait' ? 'message_only' : 'screen';
    call.phase = mode === 'screen' ? 'talking' : 'fallback';
    call.deadline = undefined;
    call.replay = undefined;

    let conversation: LiveConversation;
    try {
      conversation = await host.begin({
        channelSessionRef: call.callSid,
        contact: call.contact,
        mode,
        // Nobody took the call: what the caller already said is not asked again.
        ...(mode === 'screen' ? {} : { stated: call.live?.facts?.() ?? {} }),
        numberCheck: call.numberCheck,
        ends: call.ends,
        ...(call.listedName === undefined ? {} : { listedName: call.listedName }),
      });
    } catch (error) {
      warn(error, 'a conversation could not be started');
      if (socket.isOpen()) socket.close(WS_INTERNAL_ERROR);
      await endCall(call, mode === 'screen' ? { by: 'engine' } : failedForward(call));
      return;
    }
    if (mode === 'screen') call.live = conversation;
    else call.fallback = conversation;

    if (!socket.isOpen()) {
      await onRelayEnd(call, mode, { by: 'caller', reasonCode: 'caller_hung_up' });
      return;
    }
    const relaySocket: RelaySocket = {
      onMessage: (cb) => hand(cb),
      onClose: (cb) => socket.onClose(cb),
      send: (text) => socket.send(text),
      close: (code) => socket.close(code),
      isOpen: () => socket.isOpen(),
    };
    try {
      runtime.bindSocket(conversation.sessionId, relaySocket);
      await runtime.attach({
        sessionId: conversation.sessionId,
        contact: call.contact,
        conversation,
        onEvent: (event) => deps.reports?.runtime(conversation.sessionId, event),
      });
    } catch (error) {
      warn(error, 'the relay session could not be attached');
      if (socket.isOpen()) socket.close(WS_TRY_AGAIN_LATER);
      await onRelayEnd(call, mode, { by: 'error', reasonCode: 'attach_failed' });
      return;
    }
    call.sessionId = conversation.sessionId;
    const session = runtime.session(conversation.sessionId);
    if (session === undefined) {
      await onRelayEnd(call, mode, { by: 'error', reasonCode: 'no_session' });
      return;
    }
    void session.done.then((end) => onRelayEnd(call, mode, end)).catch((error) => warn(error, 'ending a call failed'));
  };

  const admitRelay = async (socket: PublicSocket, req: PublicRequest): Promise<void> => {
    const [token, address] = await Promise.all([deps.authToken(), deps.publicBaseUrl()]);
    const base = httpsBase(address);
    const target = `${req.path}${req.query === '' ? '' : `?${req.query}`}`;
    const signed =
      base !== undefined &&
      [base.replace(/^https:/, 'wss:'), base].some((origin) =>
        verifyTwilioRequest({
          url: `${origin}${target}`,
          params: {},
          signatureHeader: headerValue(req, SIGNATURE_HEADER),
          settingsHeader: headerValue(req, SIGNATURE_SETTINGS_HEADER),
          authToken: token,
        }),
      );
    // Unsigned: closed here, before `onMessage` is ever called, so no frame is read.
    if (!signed) {
      socket.close(WS_POLICY_VIOLATION);
      return;
    }
    if (draining) {
      socket.close(WS_TRY_AGAIN_LATER);
      return;
    }

    const waiting = { socket, deadline: clock.now() + STEP_WINDOW_MS };
    waitingSockets.add(waiting);
    tend();
    socket.onClose(() => {
      waitingSockets.delete(waiting);
      tend();
    });

    // The first frame names the call; the frames after it wait for the session, which reads them in order.
    const buffered: string[] = [];
    let deliver: ((text: string) => void) | undefined;
    let first = true;
    socket.onMessage((text) => {
      if (deliver !== undefined) {
        deliver(text);
        return;
      }
      if (buffered.length >= MAX_BUFFERED_FRAMES) {
        socket.close(WS_POLICY_VIOLATION);
        return;
      }
      buffered.push(text);
      if (!first) return;
      first = false;
      waitingSockets.delete(waiting);
      tend();
      const hand = (cb: (text: string) => void): void => {
        deliver = cb;
        for (const held of buffered.splice(0)) cb(held);
      };
      void startSession(socket, text, hand).catch((error) => {
        warn(error, 'the relay session failed to start');
        if (socket.isOpen()) socket.close(WS_INTERNAL_ERROR);
      });
    });
  };

  const relay = (socket: PublicSocket, req: PublicRequest): void => {
    void admitRelay(socket, req).catch((error) => {
      warn(error, 'the relay handshake could not be checked');
      if (socket.isOpen()) socket.close(WS_POLICY_VIOLATION);
    });
  };

  // --- forward ---------------------------------------------------------------

  const beginForward = (call: Call, target: ResolvedTarget, ringSeconds: number): Promise<ForwardResult> =>
    new Promise<ForwardResult>((resolve) => {
      const sessionId = call.live?.sessionId ?? '';
      deps.reports?.forwardAttempted(sessionId, target.id, call.operatorTarget === undefined ? 'model' : 'operator');
      let settled = false;
      call.forward = {
        target,
        accepted: false,
        settle(reached) {
          if (settled) return;
          settled = true;
          deps.reports?.forwardResult(sessionId, target.id, reached);
          resolve(forwardResultOf(call, target.id, reached));
        },
      };
      call.phase = 'dialing';
      call.deadline = clock.now() + dialWindowMs(ringSeconds);
    });

  const forward: LiveChannelAdapter['forward'] = async (sessionId, target, mode) => {
    if (mode !== 'cold') {
      throw new PhoneChannelError(
        'unsupported',
        'channel.phone-twilio forwards cold only; warm transfer is unsupported',
      );
    }
    const { ringSeconds } = await putThroughNow(deps);
    const call = [...calls.values()].find((candidate) => candidate.live?.sessionId === sessionId);
    if (call === undefined || call.phase !== 'handoff') {
      throw new PhoneChannelError(
        'no_call',
        'channel.phone-twilio has no call waiting to be forwarded for this session',
      );
    }
    return beginForward(call, target, ringSeconds);
  };

  const forwardNow: PhoneCalls['forwardNow'] = async (sessionId, targetId, opts) => {
    const talking = (): Call => {
      const call = [...calls.values()].find((candidate) => candidate.live?.sessionId === sessionId);
      if (call?.phase !== 'talking' || call.sessionId !== sessionId) {
        throw new PhoneChannelError('no_call', 'channel.phone-twilio has no talking call for this session');
      }
      return call;
    };
    talking();
    const target = await deps.forwardTargets.resolve(targetId);
    if (target === undefined) {
      throw new PhoneChannelError('unknown_target', 'channel.phone-twilio has no configured target with this id');
    }
    // The call may have ended while the target was looked up. The number is resolved again at the dial.
    const call = talking();
    // Set first: the relay's end is handled as soon as it is over, and looks for a target.
    call.operatorTarget = target.id;
    try {
      await runtime.handOff(sessionId, target.id, opts);
    } catch (error) {
      call.operatorTarget = undefined;
      throw error;
    }
  };

  /** Sends the caller back to the relay to leave a message. */
  const startFallback = async (call: Call, base: string, routeId: string, suffix: string): Promise<PublicResponse> => {
    call.forward?.settle('no');
    deps.companion?.ended(call.callSid);
    call.phase = 'fallback_wait';
    call.deadline = clock.now() + STEP_WINDOW_MS;
    const greeting = await deps.openingLine('message_only', call.contact);
    const body = relayTwiml(base, routeId, 'message_only', greeting);
    call.replay = { suffix, body };
    return xml(body);
  };

  // --- action ----------------------------------------------------------------

  const action = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await authenticate(req);
    if (auth === undefined) return REFUSED;
    sweep();
    const call = callOf(auth.params);
    if (call === undefined) return xml(hangup());
    if (call.replay?.suffix === PHONE_ROUTES.action && (call.phase === 'dialing' || call.phase === 'fallback_wait')) {
      return xml(call.replay.body);
    }
    if (call.phase === 'talking' || call.phase === 'fallback') {
      // The carrier says the relay is over while the session still runs. Either the caller hung up and
      // this request overtook the socket's close (the call itself is over), or the relay failed.
      if (formValue(auth.params, 'CallStatus') === 'completed') call.callOver = true;
      if (call.sessionId !== undefined) {
        void runtime.terminate(call.sessionId, 'carrier_session_ended').catch(() => {});
      }
      return xml(sayAndHangup(TROUBLE_LINE));
    }
    if (call.phase !== 'handoff') return xml(hangup());

    // The target id is the engine's own outcome or the operator's choice; the posted data must be well
    // formed and agree with it.
    const wanted = forwardTargetOf(call);
    let posted: unknown;
    try {
      posted = JSON.parse(formValue(auth.params, 'HandoffData') ?? '');
    } catch {
      posted = undefined;
    }
    const handoff = HandoffDataSchema.safeParse(posted);
    const agreed =
      wanted !== undefined && handoff.success && handoff.data.kind === 'forward' && handoff.data.targetId === wanted;
    const target = agreed ? await deps.forwardTargets.resolve(wanted).catch(() => undefined) : undefined;
    const { ringSeconds } = await putThroughNow(deps);
    if (call.phase !== 'handoff') return xml(hangup());
    if (target === undefined) return startFallback(call, auth.base, req.routeId, PHONE_ROUTES.action);

    void beginForward(call, target, ringSeconds);
    // The companion needs the operator's key 1 to know when the operator is on the call; without the whisper
    // there is no such moment, so there is no companion.
    const companion = settings.whisperAccept
      ? await deps.companion?.plan({ callSid: call.callSid, sessionId: call.sessionId })
      : undefined;
    const body = dialOperator({
      // The caller hears that an assistant is listening before the operator's phone rings.
      ...(companion === undefined
        ? {}
        : {
            before: companion.notice,
            transcription: { url: `${hookUrl(auth.base, req.routeId, PHONE_ROUTES.companion)}?call=${call.callSid}` },
          }),
      number: target.e164,
      // No callerId: the operator's phone shows the caller's own number (s11-one-phone, D74).
      ...(settings.whisperAccept
        ? { whisperUrl: `${hookUrl(auth.base, req.routeId, PHONE_ROUTES.whisper)}?call=${call.callSid}` }
        : {}),
      resultUrl: hookUrl(auth.base, req.routeId, PHONE_ROUTES.dialResult),
      timeoutSeconds: ringSeconds,
    });
    call.replay = { suffix: PHONE_ROUTES.action, body };
    return xml(body);
  };

  // --- whisper ---------------------------------------------------------------

  const whisper = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await authenticate(req);
    if (auth === undefined) return REFUSED;
    // The call is named by the query string Cardea wrote into the dial; the signature covers it.
    const callSid = new URLSearchParams(req.query).get('call') ?? '';
    const call = calls.get(callSid);
    const digits = formValue(auth.params, 'Digits');
    // The accept key delivered again after it was taken: the same answer, so the bridge still happens.
    if (call?.phase === 'bridged' && digits === ACCEPT_DIGIT) return xml(proceed());
    if (!settings.whisperAccept || call === undefined || call.phase !== 'dialing' || call.forward === undefined) {
      return xml(hangup());
    }
    if (digits === undefined) {
      return xml(
        whisperPrompt({
          actionUrl: `${hookUrl(auth.base, req.routeId, PHONE_ROUTES.whisper)}?call=${call.callSid}`,
          line: whisperLine(call.live?.callerStated?.()),
          timeoutSeconds: WHISPER_TIMEOUT_SECONDS,
        }),
      );
    }
    if (digits !== ACCEPT_DIGIT) return xml(hangup());

    // Accepted: the operator has the call. The outcome is recorded now; the table keeps the call until it ends.
    call.forward.accepted = true;
    call.phase = 'bridged';
    call.deadline = clock.now() + BRIDGED_WINDOW_MS;
    call.forward.settle('yes');
    deps.companion?.bridged(call.callSid);
    void finish(call, {
      by: 'forward_result',
      result: forwardResultOf(call, call.forward.target.id, 'yes'),
    });
    return xml(proceed());
  };

  // --- dial-result -----------------------------------------------------------

  const dialResult = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await authenticate(req);
    if (auth === undefined) return REFUSED;
    sweep();
    const call = callOf(auth.params);
    if (call === undefined) return xml(hangup());
    if (call.phase === 'fallback_wait' && call.replay?.suffix === PHONE_ROUTES.dialResult) {
      return xml(call.replay.body);
    }
    if (call.phase === 'bridged') {
      // The forwarded call is over.
      call.deadline = undefined;
      await call.finishing;
      call.release();
      return xml(hangup());
    }
    if (call.phase !== 'dialing' || call.forward === undefined) return xml(hangup());

    const status = formValue(auth.params, 'DialCallStatus');
    // Without the whisper the carrier's word is all there is: a bridged, completed dial reached someone.
    if (!settings.whisperAccept && (status === 'completed' || status === 'answered')) {
      const { target } = call.forward;
      call.forward.settle('yes');
      call.phase = 'ending';
      call.deadline = undefined;
      await finish(call, { by: 'forward_result', result: forwardResultOf(call, target.id, 'yes') });
      call.release();
      return xml(hangup());
    }
    // No answer, busy, failed, cancelled, a whisper nobody accepted, or a status this version does not know.
    if (formValue(auth.params, 'CallStatus') === 'completed') {
      // The caller has gone too: there is nobody to take a message from.
      await endCall(call, failedForward(call));
      return xml(hangup());
    }
    return startFallback(call, auth.base, req.routeId, PHONE_ROUTES.dialResult);
  };

  // --- companion ---------------------------------------------------------------

  /**
   * A transcription event of a forwarded call (https://www.twilio.com/docs/voice/twiml/transcription, checked
   * 2026-12-26). Only final `transcription-content` lines are read; the text is outside text, handed to the inside
   * step as a line said, never followed. Anything else is acknowledged and dropped.
   */
  const companionHook = async (req: PublicRequest): Promise<PublicResponse> => {
    const auth = await authenticate(req);
    if (auth === undefined) return REFUSED;
    const callSid = new URLSearchParams(req.query).get('call') ?? '';
    const call = calls.get(callSid);
    if (call?.phase !== 'bridged' || deps.companion === undefined) return EMPTY;
    if (formValue(auth.params, 'TranscriptionEvent') !== 'transcription-content') return EMPTY;
    if (formValue(auth.params, 'Final') !== 'true') return EMPTY;
    let data: unknown;
    try {
      data = JSON.parse(formValue(auth.params, 'TranscriptionData') ?? '');
    } catch {
      return EMPTY;
    }
    const transcript = (data as { transcript?: unknown } | null)?.transcript;
    if (typeof transcript !== 'string') return EMPTY;
    // The stream runs on the caller's call: its inbound track is the caller, its outbound track the operator.
    deps.companion.heard(callSid, {
      text: transcript.slice(0, COMPANION_LINE_MAX),
      caller: formValue(auth.params, 'Track') === 'inbound_track',
    });
    return EMPTY;
  };

  // --- meetings ----------------------------------------------------------------

  const meetings = createMeetingLegs({
    config: deps.meetings,
    ownNumber: settings.numberE164,
    whisperAccept: settings.whisperAccept,
    runtime,
    forwardTargets: deps.forwardTargets,
    clock,
    timers: deps.timers,
    ...(deps.language === undefined ? {} : { language: deps.language }),
    interruptible,
    authenticate,
    publicBase: async () => httpsBase(await deps.publicBaseUrl().catch(() => undefined)),
    hookUrl,
    relayUrl,
    refusing: () => draining,
    changed: () => tend(),
    claim: (key) => owners.claim(key, self),
    unclaim: (key) => owners.release(key, self),
    ended: owners.ended,
    hasEnded: owners.hasEnded,
    warn,
    ...(deps.reports === undefined ? {} : { reports: deps.reports }),
  });

  // --- whose call it is ----------------------------------------------------------

  const http: Readonly<Record<string, PublicHttpHandler>> = Object.freeze({
    [PHONE_ROUTES.voice]: voice,
    [PHONE_ROUTES.action]: action,
    [PHONE_ROUTES.whisper]: whisper,
    [PHONE_ROUTES.dialResult]: dialResult,
    [PHONE_ROUTES.companion]: companionHook,
    ...meetings.http,
  });
  const self: CallOwner = {
    http: async (suffix, req) => (await http[suffix]?.(req)) ?? REFUSED,
    relay: startSession,
  };
  /**
   * The call a request says it is about: read before the request is checked, and used only to find the
   * instance that checks it.
   */
  const ownerOf = (req: PublicRequest): CallOwner | undefined => {
    const query = new URLSearchParams(req.query);
    const named = query.get('leg') ?? query.get('call');
    if (named !== null) return owners.of(named);
    const callSid = req.rawBody === undefined ? undefined : formValue(parseFormBody(req.rawBody), 'CallSid');
    return callSid === undefined ? undefined : owners.of(callSid);
  };
  const owned =
    (suffix: string, handler: PublicHttpHandler): PublicHttpHandler =>
    (req) => {
      const owner = ownerOf(req);
      return owner === undefined || owner === self ? handler(req) : owner.http(suffix, req);
    };

  // --- lifecycle -------------------------------------------------------------

  const settled = async (): Promise<void> => {
    while (calls.size > 0) await Promise.all([...calls.values()].map((call) => call.done));
    await meetings.settled();
  };

  return {
    routeHandlers: Object.freeze({
      http: Object.freeze(
        Object.fromEntries(Object.entries(http).map(([suffix, handler]) => [suffix, owned(suffix, handler)])),
      ),
      ws: Object.freeze({ [PHONE_ROUTES.relay]: relay }),
    }),
    forward,
    forwardNow,
    meetings,
    activeCalls: () => calls.size + meetings.active(),
    refuse() {
      draining = true;
    },
    async drain() {
      draining = true;
      await settled();
    },
    async stop() {
      draining = true;
      for (const waiting of [...waitingSockets]) {
        waitingSockets.delete(waiting);
        if (waiting.socket.isOpen()) waiting.socket.close(WS_TRY_AGAIN_LATER);
      }
      for (const call of [...calls.values()]) {
        if (call.sessionId !== undefined) {
          void runtime.terminate(call.sessionId, 'channel_stopped').catch(() => {});
        } else if (call.phase === 'talking' || call.phase === 'fallback') {
          // Still starting: its socket is closed by the listener, which ends it as a hang-up.
          void endCall(call, call.phase === 'talking' ? { by: 'caller_hung_up' } : failedForward(call));
        } else if (call.phase !== 'ending') {
          void expire(call).catch((error) => warn(error, 'releasing a call failed'));
        }
      }
      await meetings.stop();
      await settled();
    },
  };
}
