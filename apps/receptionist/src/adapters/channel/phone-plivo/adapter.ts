import { randomBytes } from 'node:crypto';
import type { ContactRef, SttAdapter, TtsAdapter } from '@cardea/conversation';
import { z } from 'zod';
import { callerNumberOf, type PhoneEnds } from '../../../contracts/caller-number.js';
import {
  type ConversationHost,
  type EndHow,
  type ForwardResult,
  type LiveChannelAdapter,
  type LiveConversation,
  type MeetingJoiner,
  type MessageAfterForward,
  NEVER_SILENT_LINES,
  type NumberCheck,
  type ResolvedTarget,
  type RoutedAdapterInstance,
} from '../../../contracts/index.js';
import { listedNameOf } from '../../../contracts/listed-name.js';
import type {
  PublicHttpHandler,
  PublicResponse,
  PublicSocket,
  PublicSocketHandler,
} from '../../../contracts/public-routes.js';
import type { OperatorCallPort, OperatorLeg } from '../../../operator-call/leg.js';
import { offerLine, whisperLine } from '../../../phone/connect-whisper.js';
import { type RingNumbers, ringTarget } from '../../../phone/ring-target.js';
import { publicRoutePath } from '../../../public/route-grammar.js';
import type { RoomSoundMixer } from '../../../room-sound/mixer.js';
import type { CarrierSpeechRuntime } from '../../voice-runtime/carrier-speech/runtime.js';
import type { RelaySocket } from '../../voice-runtime/carrier-speech/session.js';
import { type GeminiLiveRuntime, takesMedia } from '../../voice-runtime/gemini-live/runtime.js';
import type { LiveKitPhone } from '../../voice-runtime/livekit/phone.js';
import { plivoNumberCheck } from '../number-check.js';
import type { PhoneTwilioWiring } from '../phone-twilio/descriptor.js';
import { FORWARD_TEST_LINE, phoneContact, putThroughNow } from '../phone-twilio/handlers.js';
import { type CallOwner, createCallOwners } from '../phone-twilio/owners.js';
import { dialOperator, proceed, whisperPrompt } from '../phone-twilio/twiml.js';
import {
  CONFIRM_SECONDS,
  type DialEvent,
  dialEventOf,
  EVENTS_WAIT_MS,
  noteDialEvent,
  provesTaken,
  statusWord,
} from './dial-events.js';
import type { Dialect, Verbs } from './dialect.js';
import { adapterListening, hearsPhone, unheard } from './listening.js';
import { heldMedia } from './live-media.js';
import { mediaBridge, type Speech } from './media.js';
import { createPlivoMeetings, PLIVO_MEETING_ROUTE, type PlivoMeetingConfig } from './meeting.js';
import { escapeXml, validSignature, verifiedForm, xml } from './protocol.js';
import { createPutThrough, type PutThrough } from './ring.js';
import { adapterSpeech, speaksOnPhone } from './voice.js';

export const PLIVO = 'channel.phone-plivo';
const E164 = /^\+[1-9]\d{1,14}$/;
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export const settingsSchema = z.strictObject({
  numberE164: z
    .string()
    .regex(/^\+[1-9]\d{1,14}$/)
    .optional(),
  callers: z.record(z.string().regex(/^\+[1-9]\d{1,14}$/), slug).default({}),
  menu: z.record(z.string().regex(/^\d$/), slug).default({}),
  acceptFrom: slug.optional(),
  maxConcurrentCalls: z.number().int().min(1).max(20).default(3),
});
export type Settings = z.infer<typeof settingsSchema>;
export interface PlivoWiring extends Omit<PhoneTwilioWiring, 'runtime' | 'meetings'> {
  /** What it needs to dial into a meeting (PANT-4256); without it this line joins none. */
  dialsMeetings?: PlivoMeetingConfig;
  /** Counts this line's calls for the account's limit; returns what stops counting them. */
  countCalls?(legs: () => number): () => void;
  /** A caller could not be put through, for the account had no call left to ring anybody with. */
  noLine?(): void;
  /** Carrier speech through the Deepgram bridge, or a runtime that takes the raw stream (Gemini Live or LiveKit). */
  runtime: CarrierSpeechRuntime | GeminiLiveRuntime | LiveKitPhone;
  outbound?(event: import('../../../dispatch/call-event.js').CallEvent): Promise<string | undefined>;
  /** The calls Cardea places to the operator (PANT-3665); absent, their routes answer with a hangup. */
  operatorCall?: OperatorCallPort;
  resolveLine(slug: string): Promise<object | undefined>;
  /** The room sound of one call at the stream's 8 kHz (D79); undefined for none. */
  roomSound?(): Promise<RoomSoundMixer | undefined>;
  /** What a caller hears while phones ring when there is no room sound (PANT-4151). */
  holdSound?(): Promise<RoomSoundMixer | undefined>;
  /**
   * The Plivo account of the line, to ring people on calls of Cardea's own (PANT-4151). Without it the
   * phone company's `<Dial>` rings them.
   */
  numbers?(): Promise<RingNumbers | undefined>;
  /**
   * The receptionist's text-to-speech adapter, with its character's voice when one is installed, read
   * afresh for each call (PANT-2785). Without one, or when it gives no WAV, the channel's own voice speaks.
   * `contact` is the caller: a role with several assistants speaks in the voice of the one picked (PANT-3386).
   */
  tts?(contact?: ContactRef): Promise<TtsAdapter | undefined>;
  /**
   * The receptionist's speech-to-text adapter, read afresh for each call (PANT-2932). Without one the
   * channel's own Deepgram listener hears the call, as before.
   */
  stt?(): Promise<SttAdapter | undefined>;
}
export interface Desk {
  settings: Settings;
  wiring: PlivoWiring;
  speech: Speech;
  host: ConversationHost | undefined;
  calls: Map<string, Call>;
  /**
   * Calls whose stream closed on a speech or session failure, and when to forget them (PANT-2780). The
   * redirect that follows the stream speaks the failure line with the carrier's own voice, so the
   * caller is told even when the speech provider is the part that failed.
   */
  failed: Map<string, number>;
  dialect?: Dialect;
  draining: boolean;
  /** Put-throughs of the last day, by contact: one caller cannot ring somebody's phone all day (PANT-4151). */
  rung: { contactId: string; at: number }[];
}
export interface Call {
  id: string;
  from: string;
  /** The caller, known as the call is answered, so its greeting, voice and conversation are one assistant's. */
  contact: ContactRef;
  /** What the phone network said of the caller's number; absent, it could not be checked (PANT-3622). */
  numberCheck?: NumberCheck;
  /** The name the number is listed under, from the signed callback of a number with the lookup on (PANT-3641). */
  listedName?: string;
  /** Both numbers of the call, for the operator's record only (PANT-3747); absent on a call Cardea placed. */
  ends?: PhoneEnds;
  desk: Desk;
  owner: Desk;
  /** Who speaks this call: the receptionist's speech adapter or the channel's own voice. */
  speech: Speech;
  /** Spoken over the stream when `speech` greets; otherwise the carrier says it before the stream. */
  greeting: string | undefined;
  /** Said before the greeting of a recorded call (PANT-3736), by whoever says the greeting. */
  announcement?: string;
  /** Settles once the recording has ended, before the operator is rung. */
  recordingLeft?: Promise<void>;
  phase: 'waiting' | 'talking' | 'forward' | 'dialling' | 'ending';
  /** `message_only` after a forward nobody took: the next stream can only take a message (PANT-3090). */
  mode: 'screen' | 'message_only';
  ticket: string;
  socket?: PublicSocket;
  live?: LiveConversation;
  /** The message-only conversation after a failed forward; its message is folded into `live`'s finish. */
  fallback?: LiveConversation;
  target?: string;
  /** The operator number the forward rang, in E.164. */
  dialled?: string;
  operatorLeg?: string;
  accepted?: boolean;
  /** On Plivo, what the carrier said of the dial, in the order it arrived (PANT-3653). */
  dialEvents?: DialEvent[];
  /** Told of each dial event while the result of the dial waits for one. */
  dialEvent?: () => void;
  /** The phones being rung for this caller, or the talk that came of it (PANT-4151). */
  ringing?: PutThrough;
  /** The stream was closed to bring the caller to somebody who waits. */
  streamLeft?: boolean;
  /** The public address of the line's own hooks, for the calls placed for this caller. */
  hooks?: { ring: string; result: string };
  /** The result of the dial came; a second post of it changes nothing. */
  dialOver?: boolean;
  /** The targets rung so far, by id. */
  tried?: string[];
  operator?: string;
  /** Our listening, speaking or session failed, and the call ends for that (PANT-4160). */
  broke?: boolean;
  timer: ReturnType<typeof setTimeout>;
  release(): void;
  result: Promise<ForwardResult>;
  settle(result: ForwardResult): void;
  finish(how: EndHow): Promise<void>;
}
// A line can only delegate within its own install, through resolveLine. Both ends
// count the call, but only the selected desk opens a conversation and resolves targets.
const desks = new WeakMap<object, Desk>();

const hangup = xml('<Hangup/>');
const refused = { status: 403 };
/** One line for each post about a call to the operator; the live check live-operator-call.mjs (cardea-ops repository) looks for it. */
const OPERATOR_POST_LOG = 'Plivo post about a call to the operator';
/** The names of fields alone, for the log: no value, and nothing that is not a plain name. */
const fieldNames = (names: Iterable<string>) =>
  [...new Set(names)]
    .filter((name) => /^[A-Za-z_]{1,40}$/.test(name))
    .sort()
    .join(' ');
const international = (value: string | null) =>
  value && /^\+?[1-9]\d{1,14}$/.test(value) ? `+${value.replace(/^\+/, '')}` : '';
/** How a call ended whose socket or line closed: for the caller, unless something of ours broke first. */
const leftOrBroke = (call: Pick<Call, 'broke'>): EndHow => ({ by: call.broke ? 'our_failure' : 'caller_hung_up' });
/** Remembers a failed call for the redirect that follows its stream; bounded, and forgotten after a minute. */
export function failed(call: Call) {
  call.broke = true;
  const { failed: marks, wiring } = call.owner;
  const now = wiring.clock.now();
  for (const [key, expires] of marks) if (expires <= now) marks.delete(key);
  if (marks.size < 100) marks.set(call.id, now + 60000);
}
/**
 * The caller of a new call on `desk`, as the contact its conversation and its pick of assistant are kept for.
 * `numberCheck` is what the carrier said of the number on the signed callback; only `verified` attests it.
 */
export async function callerOf(
  desk: Desk,
  from: string,
  callId: string,
  numberCheck: NumberCheck = 'unchecked',
): Promise<ContactRef> {
  const { wiring } = desk;
  const caller = phoneContact({
    salt: await wiring.contactSalt(),
    from,
    signatureValid: true,
    stirVerstat: undefined,
    numberCheck,
    callSid: callId,
  });
  return { ...caller, contactId: (await wiring.resolveContact?.(caller.contactId)) ?? caller.contactId };
}
/**
 * Keeps a new call on `desk` that was answered busy as a missed call (PANT-3654), by its caller's contact id and
 * with its numbers only to be stored (PANT-3747). Not awaited by the answer; a failure is logged without anything about the call.
 */
export function busyMissed(desk: Desk, from: string, ends: PhoneEnds, callId: string): void {
  const { wiring } = desk;
  if (wiring.missed === undefined) return;
  void callerOf(desk, from, callId)
    .then(({ contactId }) => wiring.missed?.({ callId, contactId, ends }))
    .catch(() => wiring.log?.warn({}, 'a busy call was not kept as missed'));
}
/** The voice of one new call on `desk`: its speech adapter when it has one that can speak a phone line. */
export async function speechOf(desk: Desk, contact?: ContactRef): Promise<Speech> {
  const { wiring } = desk;
  try {
    const tts = await wiring.tts?.(contact);
    if (tts !== undefined && speaksOnPhone(tts)) return adapterSpeech(tts, desk.speech, wiring.log);
    if (tts !== undefined) wiring.log?.warn({ adapterId: tts.id }, 'Plivo calls need a voice that gives WAV');
  } catch {
    wiring.log?.warn({}, 'Plivo call speech adapter unavailable');
  }
  return desk.speech;
}
/**
 * Who hears and speaks one new call on `desk`: its stt adapter listens when it has one (PANT-2932), and
 * the channel's own listener when it has none. A listener that is set but cannot hear the call ends it
 * with the speech failure line; its audio never goes to the channel's own listener instead.
 */
async function hearingOf(desk: Desk, contact: ContactRef | undefined): Promise<Speech> {
  const { wiring } = desk;
  const voice = await speechOf(desk, contact);
  let stt: SttAdapter | undefined;
  try {
    stt = await wiring.stt?.();
  } catch {
    stt = unheard;
  }
  if (stt === undefined) return voice;
  if (!hearsPhone(stt)) {
    wiring.log?.warn({ adapterId: stt.id }, 'Plivo calls need a listener that takes mu-law or PCM');
    stt = unheard;
  }
  return adapterListening(stt, voice, wiring.log);
}
/** A forward that did not reach the operator, with the message taken after it, if any. */
/** A put-through nobody took, with the words they left after it, also when the call stops from outside. */
export const failedForward = (call: Call, messageAfter = call.fallback?.messageLeft?.()): EndHow => ({
  by: 'forward_result',
  result: { mode: 'cold', targetId: call.target ?? '', reached: 'no', by: call.operator ? 'operator' : 'model' },
  ...(messageAfter === undefined ? {} : { messageAfter }),
});
/**
 * How a call ends that stops from outside (the carrier went quiet, the service closes): once it was being put through,
 * it was taken only when the operator is known to have taken it. A put-through nobody is known to have taken is told
 * to the operator, never lost (PANT-4292).
 */
export const stoppedEnd = (call: Call): EndHow => {
  if (call.mode === 'message_only') return failedForward(call);
  if (call.target === undefined || (call.phase !== 'forward' && call.phase !== 'dialling'))
    return { by: 'caller_hung_up' };
  return call.accepted === true || provesTaken(call.dialEvents ?? []) ? tookIt(call) : failedForward(call);
};
/** A forward somebody took and talked on. */
const tookIt = (call: Call): EndHow => ({
  by: 'forward_result',
  result: { mode: 'cold', targetId: call.target ?? '', reached: 'yes', by: call.operator ? 'operator' : 'model' },
});
/** Ends a call whose conversation stopped before the session ran; a message-only one is never finished itself. */
export async function abandon(call: Call, conversation: LiveConversation): Promise<void> {
  if (call.mode === 'message_only') {
    conversation.discard?.({ by: 'caller_hung_up' });
    return call.finish(failedForward(call));
  }
  try {
    await conversation.finish(leftOrBroke(call));
  } finally {
    await call.finish(leftOrBroke(call));
  }
}
export const full = (desk: Desk) => desk.draining || !desk.host || desk.calls.size >= desk.settings.maxConcurrentCalls;

export async function connect(call: Call, socket: PublicSocket, streamId: string) {
  const { desk, id } = call;
  const { wiring, host } = desk;
  if (!host) throw new Error('No host');
  const { runtime } = wiring;
  // Gemini Live or LiveKit takes the raw stream itself; carrier speech goes through the bridge, with
  // the call's own voice (PANT-2785).
  const raw = takesMedia(runtime) ? heldMedia(socket) : undefined;
  /** The account that rings people while the caller stays on this stream; without one `<Dial>` does it. */
  let rings: RingNumbers | undefined;
  const account = async () =>
    raw || call.owner.dialect || call.hooks === undefined ? undefined : call.owner.wiring.numbers?.();
  const bridge = raw
    ? undefined
    : mediaBridge(
        socket,
        streamId,
        id,
        call.speech,
        wiring.interruptible,
        () => failed(call),
        (took) => wiring.log?.info?.({ ...took }, 'Plivo reply timing'),
        () => rings !== undefined && call.mode === 'screen' && forwardedTo(call) !== undefined,
      );
  if (bridge) {
    // A room sound that cannot be opened is no room sound, never a failed call.
    void wiring.roomSound?.().then(bridge.roomSound, () => undefined);
    socket.onMessage(bridge.frame);
  }
  rings = await account().catch(() => undefined);
  await converse(bridge?.relay, false);

  /** One conversation on the stream; `again` for the one that follows phones nobody answered. */
  async function converse(relay: RelaySocket | undefined, again: boolean): Promise<void> {
    const { mode, contact } = call;
    if (!socket.isOpen()) return call.finish(mode === 'screen' ? { by: 'caller_hung_up' } : failedForward(call));
    const live = await (host as ConversationHost).begin({
      channelSessionRef: id,
      contact,
      mode,
      // Nobody took the call: what the caller already said is not asked again.
      // The record and the model get the line the caller hears, not the opening of a new call.
      ...(mode === 'screen' ? {} : { stated: call.live?.facts?.() ?? {}, opened: call.greeting }),
      numberCheck: call.numberCheck ?? 'unchecked',
      ...(call.ends === undefined ? {} : { ends: call.ends }),
      ...(call.listedName === undefined ? {} : { listedName: call.listedName }),
    });
    if (!socket.isOpen() || call.phase !== 'talking') return abandon(call, live);
    if (mode === 'screen') call.live = live;
    else call.fallback = live;
    const { sessionId } = live;
    // Raw runtimes say their own greeting. Gemini Live also needs speech for fixed lines and held calls.
    if (raw && takesMedia(runtime))
      runtime.bindMedia(sessionId, { socket: raw, streamId, speech: desk.speech, roomSound: wiring.roomSound });
    else if (relay && !takesMedia(runtime)) runtime.bindSocket(sessionId, relay);
    // A voice that greets says the greeting itself, below, and the session times it there.
    const own = !raw && (again || call.speech.greets === true);
    const greets = own && Boolean(call.greeting ?? call.announcement);
    await wiring.runtime.attach({
      sessionId,
      contact,
      conversation: greets ? { ...live, openingLine: undefined } : live,
      onEvent: (e) => wiring.reports?.runtime(sessionId, e),
    });
    const session = wiring.runtime.session(sessionId);
    if (!session) throw new Error('No session');
    // The recording starts only once the announcement has been heard to its end; the carrier has said its own by now.
    const { announcement } = call;
    if (announcement !== undefined && mode === 'screen') {
      if (!own || bridge === undefined) wiring.recordingAnnounced?.(id);
      else
        void bridge
          .sayWhole(() => session.speak(announcement))
          .then((heard) => {
            if (heard || socket.isOpen()) wiring.recordingAnnounced?.(id, heard);
          });
    }
    if (own && call.greeting && socket.isOpen()) session.speak(call.greeting);
    const end = await session.done;
    const action = live.outcome()?.action;
    if (mode === 'message_only') {
      // Its message goes into the screening conversation's outcome; it is never finished itself.
      const left = live.messageLeft?.();
      live.discard?.({ by: 'engine' });
      return call.finish(failedForward(call, left));
    }
    const target = call.operator ?? (action?.type === 'forward' ? action.targetId : undefined);
    if (end.handoff?.kind === 'forward' && target && call.phase === 'talking') {
      call.target = target;
      call.phase = 'forward';
      // While the phones ring the caller is still with the receptionist, so the recording goes on (PANT-4151).
      if (rings && bridge?.kept()) return putThrough(rings, bridge, target);
      call.recordingLeft = wiring.recordingLeaves?.(id);
      call.timer = setTimeout(() => void call.finish(failedForward(call)), 60000);
      return;
    }
    if (bridge?.kept()) bridge.close();
    await call.finish({ by: end.by === 'caller' ? 'caller_hung_up' : end.by === 'error' ? 'our_failure' : 'engine' });
  }

  /** Rings the target, and the next ones, while the caller waits on the stream (PANT-4151). */
  async function putThrough(numbers: RingNumbers, stream: NonNullable<typeof bridge>, first: string): Promise<void> {
    const { owner, hooks } = call;
    const by = call.operator ? ('operator' as const) : ('model' as const);
    const session = call.live?.sessionId ?? '';
    clearTimeout(call.timer);
    const { ringSeconds, next } = await putThroughNow(wiring);
    if (!hooks || !socket.isOpen()) return call.finish(failedForward(call));
    if (!mayRing(owner, call.contact.contactId)) {
      wiring.log?.warn({}, 'Plivo put-through not tried: too many for one caller or one day');
      return nobodyCame(stream);
    }
    if (!stream.sounding()) void wiring.holdSound?.().then(stream.hold, () => undefined);
    const ringing = createPutThrough({
      first,
      ringSeconds,
      // A phone the operator named on the live page is the only one rung (PANT-3738).
      next: async (tried) =>
        by === 'model' && next ? (await wiring.forwardTargets.after?.([...tried]))?.id : undefined,
      ring: (targetId) =>
        ringTarget(wiring.forwardTargets, numbers, targetId, {
          line: { number: owner.settings.numberE164 ?? '', answerUrl: hooks.ring },
          callerNumber: call.from,
          ringSeconds,
        }),
      numbers,
      callId: id,
      room: randomBytes(16).toString('hex'),
      ringUrl: hooks.ring,
      resultUrl: hooks.result,
      offer: () => offerLine(call.live?.callerStated?.()),
      say: stream.say,
      beforeJoin() {
        call.recordingLeft ??= wiring.recordingLeaves?.(id);
        return recordingLeft(call);
      },
      closeStream() {
        call.streamLeft = true;
        stream.leave();
      },
      attempted: (targetId) => {
        call.target = targetId;
        wiring.reports?.forwardAttempted(session, targetId, by);
      },
      result: (targetId, reached) => wiring.reports?.forwardResult(session, targetId, reached),
      after(ms, run) {
        const { timers } = owner.wiring;
        const timer = timers.setInterval(() => {
          timers.clearInterval(timer);
          run();
        }, ms);
        return () => timers.clearInterval(timer);
      },
      now: () => owner.wiring.clock.now(),
      log: (fields) => wiring.log?.info?.(fields, 'Plivo put-through'),
    });
    call.ringing = ringing;
    call.timer = setTimeout(() => void call.finish(stoppedEnd(call)), 14400000);
    stream.listen(ringing.callerSaid);
    socket.onClose(() => {
      if (!call.streamLeft) ringing.callerLeft();
    });
    const how = await ringing.done;
    if (how === 'joined') {
      return call.finish(tookIt(call));
    }
    if (how === 'caller_left') return call.finish(failedForward(call));
    // Off the stream already: the answer to the redirect opens a new one for the message.
    if (!call.streamLeft) await nobodyCame(stream);
  }

  /** The same call goes on: the caller is told, and asked for a message, on the stream they are still on. */
  async function nobodyCame(stream: NonNullable<typeof bridge>): Promise<void> {
    clearTimeout(call.timer);
    const line = await messageLine(call);
    if (!line || !socket.isOpen()) {
      if (socket.isOpen()) {
        stream.say(NEVER_SILENT_LINES.failure);
        stream.close();
      }
      return call.finish(failedForward(call));
    }
    stream.unhold();
    call.phase = 'talking';
    await converse(stream.again(), true);
  }
}

/** Where a call goes once its conversation ended for a put-through. */
function forwardedTo(call: Call): string | undefined {
  const action = call.live?.outcome()?.action;
  return call.operator ?? (action?.type === 'forward' ? action.targetId : undefined);
}

/** Readies the call for the message after phones nobody answered; its opening line, or undefined when it has none. */
async function messageLine(call: Call): Promise<string | undefined> {
  call.settle((failedForward(call) as { result: ForwardResult }).result);
  // Nobody was rung: it does not say that somebody could not take the call, and the operator hears of it (PANT-4256).
  const noLine = call.ringing?.noLine() === true;
  if (noLine) call.owner.wiring.noLine?.();
  const line = await call.desk.wiring
    .openingLine('message_only', call.contact, ...(noLine ? (['no_line'] as const) : []))
    .catch(() => undefined);
  call.mode = 'message_only';
  // Said once, as the call was answered; the recording goes on through what follows.
  delete call.announcement;
  call.greeting = line;
  return line;
}

/** Put-throughs one contact may start in an hour, and one line in a day. */
export const RINGS_AN_HOUR = 6;
export const RINGS_A_DAY = 60;
function mayRing(desk: Desk, contactId: string): boolean {
  const now = desk.wiring.clock.now();
  desk.rung = desk.rung.filter(({ at }) => now - at < 86_400_000);
  const lately = desk.rung.filter((one) => one.contactId === contactId && now - one.at < 3_600_000);
  if (lately.length >= RINGS_AN_HOUR || desk.rung.length >= RINGS_A_DAY) return false;
  desk.rung.push({ contactId, at: now });
  return true;
}

/** Waits a moment for the event that proves the key: the result of the dial can arrive before it. */
function dialEventsSettled(call: Call): Promise<void> {
  if (provesTaken(call.dialEvents ?? [])) return Promise.resolve();
  const { timers } = call.owner.wiring;
  return new Promise((resolve) => {
    const over = () => {
      timers.clearInterval(timer);
      delete call.dialEvent;
      resolve();
    };
    const timer = timers.setInterval(over, EVENTS_WAIT_MS);
    call.dialEvent = () => {
      if (provesTaken(call.dialEvents ?? [])) over();
    };
  });
}

/** How long a put-through waits for the carrier to confirm that the recording ended; the stop goes on being tried. */
const RECORDING_LEFT_MS = 3000;

/** The recording of a call has ended, or the wait for it is over. */
function recordingLeft(call: Call): Promise<void> {
  const { recordingLeft: left } = call;
  if (left === undefined) return Promise.resolve();
  const { timers } = call.owner.wiring;
  return new Promise((resolve) => {
    const over = () => {
      timers.clearInterval(timer);
      resolve();
    };
    const timer = timers.setInterval(over, RECORDING_LEFT_MS);
    left.then(over, over);
  });
}

/** Plivo hands the ticket back in its own wrapping on real calls, not as sent, so the whole ticket is looked for. */
const carriesTicket = (headers: unknown, ticket: string | undefined) =>
  ticket !== undefined &&
  (typeof headers === 'string' ? headers : (JSON.stringify(headers) ?? '')).split(/[^a-zA-Z0-9]+/).includes(ticket);

/** The call's greeting, unless its own voice says it, then its stream and the redirect that follows it. */
function streamXml(
  call: Call,
  base: string,
  routeId: string,
  hook: (suffix: string) => string,
  verbs: Verbs | undefined,
) {
  const stream = escapeXml(base.replace(/^https:/, 'wss:') + publicRoutePath('ws', routeId, 'media'));
  const { speech, ticket } = call;
  const greeting = [call.announcement, call.greeting].filter(Boolean).join(' ');
  if (call.owner.dialect && verbs)
    return xml(
      `${greeting && !speech.greets ? verbs.say(escapeXml(greeting)) : ''}${call.owner.dialect.stream(stream, ticket)}${verbs.afterStream(hook('action'))}`,
    );
  if (call.owner.dialect)
    return xml(
      `${greeting && !speech.greets ? `<Say>${escapeXml(greeting)}</Say>` : ''}${call.owner.dialect.stream(stream, ticket)}<Redirect method="POST">${hook('action')}</Redirect>`,
    );
  return xml(
    `${greeting && !speech.greets ? `<Speak>${escapeXml(greeting)}</Speak>` : ''}<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" extraHeaders="ticket=${ticket}">${stream}</Stream><Redirect method="POST">${hook('action')}</Redirect>`,
  );
}

export function plivoChannel(
  slugId: string,
  settings: Settings,
  wiring: PlivoWiring,
  speech: Speech,
  token: () => Promise<string | undefined>,
  dialect?: Dialect,
) {
  const calls = new Map<string, Call>();
  const self: Desk = {
    ...(dialect && { dialect }),
    settings,
    wiring,
    speech,
    host: wiring.host,
    calls,
    failed: new Map(),
    rung: [],
    draining: false,
  };
  const menus = new Map<string, { from: string; expires: number }>();
  const bySession = (session: string) =>
    [...calls.values()].find((c) => c.desk === self && c.live?.sessionId === session);
  const http: PublicHttpHandler = async (req) => {
    const base = (await wiring.publicBaseUrl())?.replace(/\/+$/, '');
    if (!base?.startsWith('https://')) return refused;
    const key = await token();
    const params = (dialect?.form ?? verifiedForm)(req, base, key);
    if (!params) return refused;
    const verbs = dialect?.verbs?.(key);
    const busy = xml(verbs?.busy ?? (dialect ? '<Reject reason="busy"/>' : '<Hangup reason="busy"/>'));
    const sayAndEnd = (line: string) =>
      xml(
        verbs
          ? `${verbs.say(escapeXml(line))}<Hangup/>`
          : dialect
            ? `<Say>${escapeXml(line)}</Say><Hangup/>`
            : `<Speak>${escapeXml(line)}</Speak><Hangup/>`,
      );
    const route = req.pathSuffix;
    const hook = (suffix: string) => escapeXml(base + publicRoutePath('http', req.routeId, suffix));
    if (route === 'outbound' || route === 'screen') {
      if (!wiring.outbound || !settings.numberE164 || international(params.get('From')) !== settings.numberE164)
        return refused;
      const kind =
        route === 'screen'
          ? 'digits'
          : params.get('Machine') === 'true'
            ? 'machine'
            : params.get('Event') === 'Hangup' || params.has('HangupCause')
              ? 'end'
              : 'answer';
      const text = await wiring.outbound({
        kind,
        request: params.get('RequestUUID') ?? '',
        leg: params.get('CallUUID') ?? '',
        to: international(params.get('To')),
        digit: params.get('Digits') ?? '',
      });
      if (!text) return hangup;
      return xml(
        `<GetDigits action="${hook('screen')}" method="POST" numDigits="1" retries="1"><Speak>Hello, I am an automated assistant. ${escapeXml(text)} Press 1 if you are interested, 2 if you have already booked, or 9 to opt out of future calls.</Speak></GetDigits><Hangup/>`,
      );
    }
    if (route === PLIVO_MEETING_ROUTE) {
      if (dialect || !settings.numberE164 || international(params.get('From')) !== settings.numberE164) return refused;
      // A settings change since the call was placed: the channel that placed it answers.
      const placedBy = owners.of(params.get('CallUUID') ?? '') ?? owners.of(params.get('RequestUUID') ?? '');
      if (placedBy !== undefined && placedBy !== meetingOwner) return placedBy.http(route, req);
      return xml(await meetings.post(params));
    }
    if (route === 'operator') return operatorCall(req, params, base, hook);
    if (route === 'ring') {
      // Everything about the calls placed for a caller, and the room they meet in (PANT-4151).
      if (dialect || !settings.numberE164) return refused;
      const caller = calls.get(params.get('CallUUID') ?? '');
      if (caller) {
        caller.ringing?.callerEvent(params);
        return xml('');
      }
      if (international(params.get('From')) !== settings.numberE164) return refused;
      for (const one of [...calls.values()]) {
        const answer = one.owner === self ? await one.ringing?.leg(params) : undefined;
        if (answer !== undefined) return xml(answer);
      }
      return hangup;
    }
    if (dialect && (route === 'confirm' || route === 'accept')) {
      // Found by the caller's leg; failing that (a carrier that does not send it), by the only dialling
      // call that rang this number.
      const rang = international(params.get('To'));
      const ringing = [...calls.values()].filter(
        (c) => c.owner === self && c.phase === 'dialling' && c.dialled === rang,
      );
      const call = calls.get(params.get('ParentCallSid') ?? '') ?? (ringing.length === 1 ? ringing[0] : undefined);
      const leg = params.get('CallSid');
      if (call?.phase !== 'dialling' || !leg || !call.dialled || call.dialled !== rang) return hangup;
      if (route === 'confirm') {
        if (call.operatorLeg) return hangup;
        call.operatorLeg = leg;
        const line = whisperLine(call.live?.callerStated?.());
        if (verbs) return xml(verbs.whisper({ line: escapeXml(line), accept: hook('accept'), timeoutSeconds: 6 }));
        return {
          ...hangup,
          body: whisperPrompt({
            actionUrl: hook('accept'),
            timeoutSeconds: 6,
            line,
          }),
        };
      }
      if (call.operatorLeg !== leg || params.get('Digits') !== '1' || call.accepted) return hangup;
      call.accepted = true;
      return verbs ? xml(verbs.proceed) : { ...hangup, body: proceed() };
    }
    if (route === 'confirm') {
      // The operator's leg answered: the whisper names the caller and their reason (s11-one-phone).
      // Plivo's confirmKey is the only way in; nothing the caller said is a key or an instruction.
      // The caller is found by the A leg's id; failing that, by the operator number this leg rang, when
      // only one dialling call rang it; failing that, the only dialling call. Otherwise "a caller".
      const leg = params.get('DialALegUUID') ?? params.get('ALegUUID');
      const dialling = [...calls.values()].filter((c) => c.owner === self && c.phase === 'dialling');
      const rang = international(params.get('To'));
      const sameNumber = rang ? dialling.filter((c) => c.dialled === rang) : [];
      const byLeg = leg ? calls.get(leg) : undefined;
      const call =
        (byLeg?.owner === self ? byLeg : undefined) ??
        (sameNumber.length === 1 ? sameNumber[0] : undefined) ??
        (dialling.length === 1 ? dialling[0] : undefined);
      return xml(`<Speak>${escapeXml(whisperLine(call?.live?.callerStated?.()))}</Speak>`);
    }
    const id = dialect
      ? params.get('CallSid')
      : ((route === 'result' || route === 'dial' ? params.get('DialALegUUID') : null) ?? params.get('CallUUID'));
    if (!id || !(dialect?.callId ?? /^[-a-f\d]{32,36}$/i).test(id)) return refused;
    const current = calls.get(id);
    if (current && current.owner !== self) return refused;
    if (route === 'dial') {
      // What happens on the operator's leg (PANT-3653). Plivo expects no instructions back.
      if (!current) return refused;
      if (current.phase !== 'dialling') return xml('');
      const event = dialEventOf(params.get('DialAction'));
      current.dialEvents ??= [];
      noteDialEvent(current.dialEvents, event);
      wiring.log?.info?.({ dialEvent: event, legStatus: statusWord(params.get('DialBLegStatus')) }, 'Plivo dial event');
      current.dialEvent?.();
      return xml('');
    }
    /** Rings the operator at `target`; the caller hears it ring meanwhile. */
    const ring = async (call: Call, target: ResolvedTarget): Promise<PublicResponse> => {
      const { ringSeconds } = await putThroughNow(call.desk.wiring);
      // The sound of the conversation ends before the operator's phone rings (PANT-3736).
      await recordingLeft(call);
      if (calls.get(call.id) !== call) return hangup;
      clearTimeout(call.timer);
      call.dialled = target.e164;
      call.tried = [...(call.tried ?? []), target.id];
      call.timer = setTimeout(() => void call.finish(stoppedEnd(call)), 14400000);
      call.desk.wiring.reports?.forwardAttempted(
        call.live?.sessionId ?? '',
        target.id,
        call.operator ? 'operator' : 'model',
      );
      if (verbs)
        return xml(
          verbs.dial({
            number: target.e164,
            confirm: hook('confirm'),
            result: hook('result'),
            timeoutSeconds: ringSeconds,
          }),
        );
      if (dialect)
        return {
          ...hangup,
          body: dialOperator({
            number: target.e164,
            whisperUrl: hook('confirm'),
            resultUrl: hook('result'),
            timeoutSeconds: ringSeconds,
          }),
        };
      return xml(
        `<Dial timeout="${ringSeconds}" confirmKey="1" confirmSound="${hook('confirm')}" confirmTimeout="${CONFIRM_SECONDS}" callbackUrl="${hook('dial')}" callbackMethod="POST" action="${hook('result')}" method="POST"><Number>${target.e164}</Number></Dial>`,
      );
    };
    /** Nobody took it, and the caller is off the stream: a new one, which can only take a message. */
    const askForMessage = async (call: Call): Promise<PublicResponse> => {
      clearTimeout(call.timer);
      const line = await messageLine(call);
      if (!line || !call.desk.host || calls.get(call.id) !== call) {
        await call.finish(failedForward(call));
        return sayAndEnd(NEVER_SILENT_LINES.failure);
      }
      call.ticket = randomBytes(24).toString('hex');
      call.phase = 'waiting';
      delete call.socket;
      call.timer = setTimeout(() => void call.finish(failedForward(call)), 60000);
      return streamXml(call, base, req.routeId, hook, verbs);
    };
    if (route === 'action') {
      // The stream closed on a failure: say so with the carrier's own voice before hanging up (PANT-2780).
      if (self.failed.delete(id)) return sayAndEnd(NEVER_SILENT_LINES.speechFailure);
      if (current?.ringing && current.streamLeft && current.mode === 'screen') {
        const room = current.ringing.callerArrives();
        return room === undefined ? askForMessage(current) : xml(room);
      }
      if (current?.phase !== 'forward' || !current.target) return hangup;
      current.phase = 'dialling';
      const target = await current.desk.wiring.forwardTargets.resolve(current.target);
      if (!target || !E164.test(target.e164) || calls.get(id) !== current) {
        await current.finish(failedForward(current));
        return hangup;
      }
      return ring(current, target);
    }
    if (route === 'result' && current?.ringing) {
      if (current.mode !== 'screen') return hangup;
      const gone = params.get('CallStatus') === 'completed';
      return current.ringing.callerDone(gone) || gone ? hangup : askForMessage(current);
    }
    if (route === 'result') {
      if (current?.phase !== 'dialling' || !current.target || current.dialOver) return hangup;
      const status = params.get(dialect ? 'DialCallStatus' : 'DialStatus');
      let taken = status === 'completed' && current.accepted === true;
      if (!dialect) {
        // Voicemail may end a dial as completed too: only the key says that somebody took it (PANT-3653).
        current.dialOver = true;
        if (status === 'completed') await dialEventsSettled(current);
        const events = current.dialEvents ?? [];
        taken = status === 'completed' && provesTaken(events);
        wiring.log?.info?.(
          {
            dialStatus: statusWord(status),
            callStatus: statusWord(params.get('CallStatus')),
            ringStatus: statusWord(params.get('DialRingStatus')),
            hangupCause: statusWord(params.get('DialHangupCause')),
            dialEvents: events.join(' ') || 'none',
            taken,
          },
          'Plivo dial result',
        );
        // The service stopped, or the call ran out, while the event was waited for.
        if (current.phase !== 'dialling' || calls.get(id) !== current) return hangup;
      }
      const reached = taken ? 'yes' : 'no';
      current.desk.wiring.reports?.forwardResult(current.live?.sessionId ?? '', current.target, reached);
      const result: ForwardResult = {
        mode: 'cold',
        targetId: current.target,
        reached,
        by: current.operator ? 'operator' : 'model',
      };
      // Nobody took it and the caller has gone too: there is nobody to take a message from.
      if (reached === 'yes' || params.get('CallStatus') === 'completed') {
        await current.finish({ by: 'forward_result', result });
        return hangup;
      }
      // Nobody took it, and the operator wants the next phone tried before a message is taken (PANT-3738). A phone the
      // operator named on the live page is the only one rung.
      if (!current.operator && (await putThroughNow(current.desk.wiring)).next) {
        const next = await current.desk.wiring.forwardTargets.after?.(current.tried ?? []).catch(() => undefined);
        if (calls.get(id) !== current) return hangup;
        if (next !== undefined && E164.test(next.e164)) {
          current.target = next.id;
          current.dialOver = false;
          current.dialEvents = [];
          delete current.accepted;
          delete current.operatorLeg;
          return ring(current, next);
        }
      }
      // Nobody took it: the caller is told and asked for a message, on a new stream that can only take
      // one (S11.16, PANT-3090). Its outcome is `message_taken` why `forward_failed`.
      return askForMessage(current);
    }
    if (current) return busy;
    if (!settings.numberE164 || international(params.get('To')) !== settings.numberE164) return refused;
    const from = international(params.get('From'));
    const ends: PhoneEnds = { from: callerNumberOf(from), to: settings.numberE164 };
    // A new call answered busy never reaches a conversation: it is kept as a missed call (PANT-3654).
    const missed = (on: Desk = self) => {
      busyMissed(on, from, ends, id);
      return busy;
    };
    // A phone that is being rung for a caller sends calls on to this line: it does not get to talk to itself.
    const sentOn = international(params.get('ForwardedFrom'));
    if ([...calls.values()].some(({ ringing }) => ringing?.rang(sentOn) || (ringing && from === settings.numberE164)))
      return busy;
    if (full(self)) return missed();
    // The operator's forwarding test of an old line, come back through it (s11-one-phone).
    if (wiring.forwardTestArrived !== undefined) {
      const forwardedFrom = params.get('ForwardedFrom');
      const test = await wiring
        .forwardTestArrived({ from, ...(forwardedFrom ? { forwardedFrom: international(forwardedFrom) } : {}) })
        .catch(() => false);
      if (test) return sayAndEnd(FORWARD_TEST_LINE);
    }
    const now = wiring.clock.now();
    for (const [key, m] of menus) if (m.expires <= now) menus.delete(key);
    let selected = settings.callers[from];
    if (route === 'menu') {
      const pending = menus.get(id);
      if (!pending || pending.from !== from) return refused;
      menus.delete(id);
      const digit = params.get('Digits') ?? '';
      selected = /^\d$/.test(digit) ? settings.menu[digit] : undefined;
    } else if (!selected && Object.keys(settings.menu).length) {
      if (menus.size >= 100) return missed();
      menus.set(id, { from, expires: now + 60000 });
      const prompt = Object.entries(settings.menu)
        .map(([digit, slug]) => `Press ${digit} for ${slug}.`)
        .join(' ');
      return xml(
        `<GetDigits action="${hook('menu')}" method="POST" numDigits="1" timeout="5"><Speak>${prompt} Or wait for reception.</Speak></GetDigits><Redirect method="POST">${hook('menu')}</Redirect>`,
      );
    }
    let desk = self;
    if (selected && selected !== slugId) {
      const instance = await wiring.resolveLine(selected);
      const other = instance && desks.get(instance);
      if (!other || other.settings.acceptFrom !== slugId) return missed();
      desk = other;
    }
    let greeting: string | undefined;
    let announcement: string | undefined;
    let contact: ContactRef;
    // The real Plivo's STIR/SHAKEN answer, from the form whose signature was just checked. A real line sends it as
    // `STIRVerification` (PANT-4167); the other spelling is what Cardea read before. A dialect carrier's form has no
    // such field Cardea reads yet: its numbers could not be checked.
    const numberCheck = dialect
      ? 'unchecked'
      : plivoNumberCheck(params.get('STIRVerification') ?? params.get('StirVerification'), wiring.log);
    // Which fields came, never what is in them: a name the carrier changes shows here (PANT-4167).
    if (!dialect) wiring.log?.info?.({ fields: fieldNames(params.keys()), numberCheck }, 'Plivo asked for a new call');
    // The listed name, sent only for a number whose name lookup is on (PANT-3641): outside text, operator only.
    const listedName = dialect ? undefined : listedNameOf(params.get('cnam_lookup_result'));
    try {
      // Who calls is known before the first word, so a role with several assistants greets and speaks
      // as the one picked for this caller (PANT-3386).
      contact = await callerOf(desk, from, id, numberCheck);
      greeting = await desk.wiring.openingLine('screen', contact);
      const announced = await desk.wiring.recordingAnnouncement?.(id, greeting, contact);
      if (announced !== undefined) {
        // Only the real Plivo records; a call that would be announced and could not be is not taken.
        if (dialect || !desk.wiring.recordingAnnounced) return missed(desk);
        ({ announcement, greeting } = announced);
      }
    } catch {
      return missed(desk);
    }
    const voice = await hearingOf(desk, contact);
    if (full(self) || full(desk) || calls.has(id) || desk.calls.has(id)) return missed(desk);
    const call = hold({
      id,
      from,
      contact,
      numberCheck,
      ...(listedName === undefined ? {} : { listedName }),
      ends,
      desk,
      speech: voice,
      greeting,
      ...(announcement === undefined ? {} : { announcement }),
      ...(dialect
        ? {}
        : {
            hooks: {
              ring: base + publicRoutePath('http', req.routeId, 'ring'),
              result: base + publicRoutePath('http', req.routeId, 'result'),
            },
          }),
    });
    return streamXml(call, base, req.routeId, hook, verbs);
  };
  /** Takes one new call: from here its stream may open, with the ticket only this answer carries. */
  function hold(
    made: Pick<
      Call,
      | 'id'
      | 'from'
      | 'contact'
      | 'numberCheck'
      | 'listedName'
      | 'ends'
      | 'desk'
      | 'speech'
      | 'greeting'
      | 'announcement'
      | 'hooks'
    >,
    over: () => void = () => {},
  ): Call {
    const { id, desk } = made;
    let settle!: Call['settle'];
    const result = new Promise<ForwardResult>((resolve) => {
      settle = resolve;
    });
    let finishing: Promise<void> | undefined;
    const call: Call = {
      ...made,
      owner: self,
      ticket: randomBytes(24).toString('hex'),
      phase: 'waiting',
      mode: 'screen',
      release: desk.wiring.runtime.hold(),
      result,
      settle,
      timer: setTimeout(() => void call.finish({ by: 'caller_hung_up' }), 60000),
      finish(how) {
        finishing ??= (async () => {
          call.phase = 'ending';
          clearTimeout(call.timer);
          call.settle(
            how.by === 'forward_result' ? how.result : { mode: 'cold', targetId: call.target ?? '', reached: 'no' },
          );
          try {
            await call.live?.finish(how.by === 'caller_hung_up' ? leftOrBroke(call) : how);
            // The callback did not say whether the number was checked: the carrier's own record may (PANT-4167).
            if (!dialect && call.numberCheck === 'unchecked' && call.live)
              desk.wiring.lateCheck?.({ callId: call.live.sessionId, carrierCallId: id });
          } catch {
            desk.wiring.log?.warn({}, 'Plivo call outcome failed');
          } finally {
            calls.delete(id);
            desk.calls.delete(id);
            call.release();
            over();
          }
        })();
        return finishing;
      },
    };
    calls.set(id, call);
    desk.calls.set(id, call);
    return call;
  }
  /**
   * A call Cardea placed to the operator (PANT-3665). The talk starts as soon as they answer, on a desk of its own,
   * with its own host, listener and voice and none of the receptionist's.
   */
  async function operatorCall(
    req: Parameters<PublicHttpHandler>[0],
    params: URLSearchParams,
    base: string,
    hook: (suffix: string) => string,
  ) {
    const id = params.get('CallUUID') ?? '';
    const port = wiring.operatorCall;
    const from = international(params.get('From'));
    // Which fields came, never what is in them: how a real line posts is known only from a call (docs/live-checks.yaml).
    wiring.log?.info?.(
      { post: req.pathSuffix, fields: fieldNames(params.keys()), fromLine: from === settings.numberE164 },
      OPERATOR_POST_LOG,
    );
    if (dialect || !port || !settings.numberE164 || from !== settings.numberE164) return refused;
    if (id !== '' && !/^[-a-f\d]{32,36}$/i.test(id)) return refused;
    const event = params.get('Event');
    const kind =
      event === 'MachineDetection' || (!event && params.has('Machine'))
        ? 'machine'
        : event === 'Hangup' || params.has('HangupCause')
          ? 'end'
          : 'answer';
    const current = calls.get(id);
    if (kind === 'end') await current?.finish({ by: 'caller_hung_up' });
    const step = await port.event({
      kind,
      from,
      to: international(params.get('To')),
      request: params.get('RequestUUID') ?? '',
      leg: id,
    });
    if (kind === 'machine' || kind === 'end') return xml('');
    if (step.do === 'hangup') return hangup;
    // The answer posted twice: the same stream, unless it is open already.
    const again = calls.get(id);
    if (again) return again.phase === 'waiting' ? streamXml(again, base, req.routeId, hook, undefined) : hangup;
    if (self.draining) {
      step.leg.ended();
      return hangup;
    }
    const call = hold(await operatorSide(id, step.leg), step.leg.ended);
    return streamXml(call, base, req.routeId, hook, undefined);
  }
  async function operatorSide(id: string, leg: OperatorLeg) {
    const desk: Desk = {
      ...self,
      host: leg.host,
      calls: new Map(),
      wiring: {
        ...wiring,
        host: leg.host,
        runtime: leg.runtime,
        interruptible: true,
        tts: leg.tts,
        stt: leg.stt,
        reports: undefined,
        roomSound: undefined,
      },
    };
    // The update is never put in what the phone company is told to say: it is spoken over the stream.
    const speech = { ...(await hearingOf(desk, leg.contact)), greets: true };
    return { id, from: '', contact: leg.contact, desk, speech, greeting: leg.greeting };
  }
  // --- meetings it dials into (PANT-4256) ---
  const owners = wiring.owners ?? createCallOwners();
  const meetingOwner: CallOwner = {
    http: (_route, req) => Promise.resolve(http(req)),
    async relay(socket, text) {
      const frame = JSON.parse(text);
      const taken = meetings.take(socket, frame.start.callId, frame.start.streamId, (ticket) =>
        carriesTicket(frame.extra_headers, ticket),
      );
      if (!taken) socket.close(1008);
    },
  };
  const meetings = createPlivoMeetings({
    config: dialect ? undefined : wiring.dialsMeetings,
    ownNumber: settings.numberE164,
    wiring,
    async speech() {
      const [stt, tts] = await Promise.all([wiring.stt?.(), wiring.tts?.()]);
      if (speech.deaf && (stt === undefined || tts === undefined || !speaksOnPhone(tts))) return undefined;
      if (stt !== undefined && !hearsPhone(stt)) return undefined;
      return hearingOf(self, undefined);
    },
    async addresses() {
      const base = (await wiring.publicBaseUrl().catch(() => undefined))?.replace(/\/+$/, '');
      const routeId = await wiring.dialsMeetings?.routeId();
      if (!base?.startsWith('https://') || routeId === undefined) return undefined;
      return {
        hook: base + publicRoutePath('http', routeId, PLIVO_MEETING_ROUTE),
        stream: base.replace(/^https:/, 'wss:') + publicRoutePath('ws', routeId, 'media'),
      };
    },
    refusing: () => self.draining,
    changed: () => {},
    claim: (key) => owners.claim(key, meetingOwner),
    release: (key) => owners.release(key, meetingOwner),
  });
  const uncount = wiring.countCalls?.(
    () =>
      [...calls.values()].reduce((sum, one) => sum + 1 + (one.ringing?.legs() ?? (one.dialled ? 1 : 0)), 0) +
      meetings.active(),
  );
  const media = (socket: PublicSocket) => {
    const timer = setTimeout(() => socket.close(1008), 5000);
    socket.onClose(() => clearTimeout(timer));
    socket.onMessage((text) => {
      clearTimeout(timer);
      try {
        const frame = JSON.parse(text);
        const callId = frame.start?.callId;
        const call = calls.get(callId);
        if (!dialect && call === undefined && frame.event === 'start' && typeof frame.start.streamId === 'string') {
          const placedBy = owners.of(String(callId));
          if (placedBy !== undefined) {
            void placedBy.relay(socket, text, () => {}).catch(() => socket.close(1011));
            return;
          }
        }
        if (
          frame.event !== 'start' ||
          !call ||
          call.owner !== self ||
          call.phase !== 'waiting' ||
          !carriesTicket(frame.extra_headers, call.ticket) ||
          typeof frame.start.streamId !== 'string' ||
          !frame.start.streamId
        ) {
          wiring.log?.warn(
            {
              event: frame.event === 'start',
              known: call !== undefined,
              ticket: carriesTicket(frame.extra_headers, call?.ticket),
              fields: fieldNames([...Object.keys(frame), ...Object.keys(frame.start ?? {})]),
            },
            'Plivo stream refused',
          );
          return socket.close(1008);
        }
        clearTimeout(call.timer);
        call.phase = 'talking';
        call.socket = socket;
        void connect(call, socket, frame.start.streamId).catch(() => {
          failed(call);
          socket.close(1011);
          void call.finish(call.mode === 'screen' ? { by: 'engine' } : failedForward(call));
        });
      } catch {
        socket.close(1008);
      }
    });
  };
  // The public mount buffers frames until onMessage. Do not consume any until
  // the V3 signature authenticates the public WSS URL, independent of the proxy.
  const signedMedia: PublicSocketHandler = (socket, req) => {
    void Promise.all([wiring.publicBaseUrl(), token()])
      .then(([url, secret]) => {
        if (!socket.isOpen()) return;
        if (dialect) {
          const wss = url?.startsWith('https://') && url.replace(/\/+$/, '').replace(/^https:/, 'wss:') + req.path;
          const ticket = wss ? dialect.ticket(req, req.query ? `${wss}?${req.query}` : wss, secret) : undefined;
          const call = ticket && [...calls.values()].find((c) => c.phase === 'waiting' && c.ticket === ticket);
          if (!call) return socket.close(1008);
          return media(dialect.socket(socket, call.id, call.ticket));
        }
        // Plivo signs the stream's address as `http://` on real calls today and says `wss://` replaces it, so both
        // count. The form covers the same host, path, nonce and key either way.
        const signed = (scheme: string) =>
          url?.startsWith('https://') === true &&
          validSignature(req, url.replace(/\/+$/, '').replace(/^https:/, scheme) + req.path, secret);
        if (!signed('http:') && !signed('wss:')) {
          wiring.log?.warn({}, 'Plivo stream refused: its signature does not match');
          return socket.close(1008);
        }
        media(socket);
      })
      .catch(() => socket.close(1011));
  };
  const endCalls = () =>
    Promise.all(
      [...calls.values()].map((c) => {
        if (c.ringing?.stop()) return c.finish(tookIt(c));
        c.socket?.close(1001);
        return c.finish(stoppedEnd(c));
      }),
    );
  /** A settings change builds the next channel: calls end as ever, a meeting it is in goes on to its own end. */
  const letGo = async () => {
    self.draining = true;
    await endCalls();
    await meetings.settled();
  };
  const channel: LiveChannelAdapter &
    Partial<MeetingJoiner> &
    RoutedAdapterInstance & {
      forwardNow: NonNullable<LiveChannelAdapter['forwardNow']>;
      activeCalls(): number;
      refuse(): void;
      stop(): Promise<void>;
    } = {
    traits: { kind: 'live', features: dialect ? ['audio', 'dtmf'] : ['audio', 'dtmf', 'can_join_meeting'] },
    ...(dialect ? {} : meetings.joiner),
    routeHandlers: {
      http: dialect
        ? { voice: http, action: http, confirm: http, accept: http, result: http }
        : {
            voice: http,
            menu: http,
            action: http,
            result: http,
            confirm: http,
            dial: http,
            outbound: http,
            screen: http,
            operator: http,
            ring: http,
            [PLIVO_MEETING_ROUTE]: http,
          },
      ws: { media: signedMedia },
    },
    activeCalls: () => calls.size + meetings.active(),
    refuse() {
      self.draining = true;
    },
    async stop() {
      self.draining = true;
      await meetings.stop();
      await endCalls();
    },
    async run(host, signal) {
      self.host = host;
      if (!signal.aborted)
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      await letGo();
    },
    async dispose() {
      await letGo();
      uncount?.();
      await wiring.close?.();
    },
    async forwardNow(session, targetId, opts) {
      const call = bySession(session);
      if (call?.phase !== 'talking' || !(await wiring.forwardTargets.resolve(targetId)))
        throw new Error('No live Plivo call or configured target');
      call.operator = targetId;
      try {
        await wiring.runtime.handOff(session, targetId, opts);
      } catch (error) {
        delete call.operator;
        throw error;
      }
    },
    async forward(session, target, mode) {
      const call = bySession(session);
      if (!call || mode !== 'cold' || call.target !== target.id) throw new Error('No matching Plivo handoff');
      return call.result;
    },
  };
  desks.set(channel, self);
  wiring.opened?.(channel);
  return channel;
}
