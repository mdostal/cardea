// Joining a meeting by dialling in, whichever phone company carries the call (j3-dial-in-join, meetings plan 4.3;
// lifted out of the Twilio channel for PANT-4256): the table of the calls to meetings, the wait until the bridge has
// let the receptionist in, and the meeting-join contract over them. A carrier's own file answers its requests, writes
// its instructions and opens the stream; everything it decides about a leg goes through this table.
//
// Trust rules.
// - The number is checked against the number policy here too, immediately before the call: this is the
//   last code before money is spent. Nothing else in a join decides a number.
// - The bridge is a machine. Until the gate has settled nothing heard is a turn and nothing is spoken but the name a
//   bridge asks for; after it, what the bridge says is still never a turn.
// - What a bridge asks for is answered from the invitation's own digits, a few times and no more. Nothing it says
//   chooses what is pressed beyond a fixed list (phrases.ts).
// - Results and reports hold enums and ids. The number, the digits and the carrier's text are in no
//   log line, event or error.
import type { Clock, ContactRef } from '@cardea/conversation';
import {
  DIAL_DIGITS_PATTERN,
  type JoinRequest,
  type JoinResult,
  type LeaveReason,
  type LiveConversation,
  type MeetingForward,
  type MeetingJoiner,
  type MeetingJoinTarget,
  type MeetingMedia,
  type MeetingStateSignal,
} from '../../../contracts/index.js';
import { newOpaqueId } from '../../../log/audit.js';
import { allowed } from '../../../meetings/invite/number-policy.js';
import { decodeInbound } from '../../voice-runtime/carrier-speech/codec.js';
import type { CarrierSpeechRuntime } from '../../voice-runtime/carrier-speech/runtime.js';
import type { RelayEnd, RelaySocket, RelayTimers } from '../../voice-runtime/carrier-speech/session.js';
import type { PhoneCallReports } from '../phone-twilio/handlers.js';
import { MeetingDialError, type MeetingDialer } from './dialer.js';
import {
  type BridgeAsk,
  bridgeAsk,
  bridgePrompt,
  endsMeeting,
  isBridgeSpeech,
  isFarewell,
  keysFor,
  saysOver,
  UNMUTE_KEYS,
} from './phrases.js';

/** How long the bridge's phone rings. */
export const BRIDGE_RING_SECONDS = 30;
/** How long a placed call may go unanswered and unreported: the ring, the carrier's margin and the webhook. */
export const ANSWER_WINDOW_MS = (BRIDGE_RING_SECONDS + 5 + 15) * 1000;
/** How long the carrier has to take any other next step. */
export const STEP_WINDOW_MS = 30_000;
/** How long the runner has to hand over the conversation once joined. */
const ATTACH_WINDOW_MS = 30_000;
/** How long the closing words may take once the conversation has ended by itself. */
export const CLOSING_WINDOW_MS = 15_000;
/** Added to the carrier's own time limit, so it never ends a meeting before the receptionist does. */
const LIMIT_MARGIN_SECONDS = 60;
const TICK_MS = 500;
/** How long a bridge that did not take the digits has to ask for them again. */
const ASK_AGAIN_MS = 15_000;
/** The receptionist speaks this long after the bridge's last words, at the soonest. */
const BRIDGE_PAUSE_MS = 2_000;
/** What a bridge asks for again is answered this often; after that it is left to say what is wrong. */
export const MOST_PRESSES = 4;

/** The bridge said that the meeting is over and keeps the line: it is, once nobody spoke for so long. */
export const OVER_QUIET_MS = 10_000;
/** Speech that never becomes a sentence, such as the bridge repeating itself, keeps the line no longer than this. */
const OVER_MOST_MS = 60_000;

const WS_POLICY_VIOLATION = 1008;

/** What a receptionist's dial-in joins need, on any carrier. */
export interface PhoneMeetingConfig {
  /** The public route id of this receptionist's phone channel. */
  routeId(): Promise<string | undefined>;
  /** The countries a dial-in number may be in, ISO 3166 alpha-2. */
  allowedCountries: readonly string[];
  /** `meetings.max_minutes`, `meetings.admit_wait_seconds` and `meetings.dial_in.settle_seconds`. */
  maxMinutes: number;
  admitWaitSeconds: number;
  settleSeconds: number;
}

/** What a carrier that keeps the stream open can do on it. */
export interface Door {
  /** Presses keys on the call. */
  press(keys: string): void;
  /** Says a name to a bridge that asks for one. */
  say(line: string): void;
  /** Runs `say` and waits until what it said has been heard whole; false when the call ended first. */
  whole(say: () => void, stands?: () => boolean): Promise<boolean>;
  /** Stops the reply being said and those that wait. A line said whole is still heard. */
  cut(): void;
}

export interface LegTableDeps {
  config: PhoneMeetingConfig | undefined;
  dialer: MeetingDialer | undefined;
  /** The receptionist's own number, which every join calls from. */
  ownNumber: string | undefined;
  runtime: CarrierSpeechRuntime;
  clock: Clock;
  timers: RelayTimers;
  /** Where the carrier asks about this leg and reports its end; undefined without a public address. */
  addresses(leg: { id: string }): Promise<{ answerUrl: string; statusUrl: string } | undefined>;
  /** Why no call can be placed now, asked last before it is. */
  held?(req: JoinRequest): Promise<'no_line_free' | 'provider_error' | undefined>;
  /** What a line that goes in a meeting means: `ended`, or `lost` where it is dialled again. */
  lineGone: 'ended' | 'lost';
  /** The call is over once its stream closed after the last words; otherwise the carrier asks what is next. */
  endsWithStream: boolean;
  /** Whether the operator can be brought into the meeting on this call. */
  forwards: boolean;
  /** True once the channel takes nothing new. */
  refusing(): boolean;
  /** A leg was added or is over. */
  changed(): void;
  /** Says which keys (a leg id, a call id) this channel instance answers for. */
  claim(key: string): void;
  unclaim(key: string): void;
  /** The phone company named the call of this leg. */
  called?(leg: Leg, callId: string): void;
  /** Remembers a leg that is over, for a request of it that comes late. */
  ended(legId: string, callId: string): void;
  warn(error: unknown, msg: string): void;
  reports?: Pick<PhoneCallReports, 'runtime'>;
}

export type Phase =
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
  socket: RelaySocket;
  /** The carrier's first frame, which the speech runtime reads too. */
  setupText: string;
  /** Gets every later frame; before it is set, the settle gate reads them. */
  deliver?: (text: string) => void;
  /** It is closed, whatever the session was still doing. */
  gone?: boolean;
}

export interface Leg {
  readonly id: string;
  readonly meetingId: string;
  readonly target: MeetingJoinTarget;
  readonly placedAt: number;
  phase: Phase;
  callId?: string;
  deadline?: number;
  /** When the bridge is taken to have let the receptionist in. */
  settleAt?: number;
  waiting: boolean;
  /** The bridge did not take the digits; it is given a moment to ask for them again. */
  wrong: boolean;
  /** It did not take them once: what is pressed after that is given as long to be refused. */
  refused: boolean;
  onWaiting(): void;
  settle(result: JoinResult): void;
  relay?: Relay;
  sessionId?: string;
  end?: RelayEnd;
  forward?: { targetId: string; number?: string; settle(result: MeetingForward): void; overNow(): void };
  door?: Door;
  /** How often a key was pressed because the bridge asked. */
  presses: number;
  /** It was told how to unmute itself, and did. */
  unmuted: boolean;
  /** The bridge said that the meeting is over or that it was put out: the line going is no accident. */
  toldOver: boolean;
  /** Since when it has said so while the line stays up, and when the leg ends for it. */
  ending?: { since: number; at: number };
  /** Listening or speaking failed here: once its last words are said the line counts as gone. */
  broke: boolean;
  /** The opening line was heard to its end. */
  announced: Promise<boolean>;
  /** A line the meeting gave it is being handed to the session. */
  given: boolean;
  heard(whole: boolean): void;
  onCall?: (callId: string) => void;
  /** The answer that put the leg in its phase, for a repeated delivery of the same step. */
  replay?: { step: string; body: string };
  signal?: MeetingStateSignal;
  onState?: (signal: MeetingStateSignal) => void;
  hangUp?: Promise<void>;
  readonly placed: Promise<void>;
  readonly done: Promise<void>;
  over(): void;
}

export interface LegTable {
  readonly legs: ReadonlyMap<string, Leg>;
  known(leg: Leg, callId: string): void;
  within(leg: Leg, ms: number): void;
  byMeeting(meetingId: string): Leg | undefined;
  finish(leg: Leg, how: { result?: JoinResult; signal?: MeetingStateSignal; hangUp: boolean }): Promise<void>;
  /** The line of this leg went without anybody here ending it. */
  lineWent(leg: Leg): MeetingStateSignal;
  /** The stream of a leg opened. `hand` gives every frame, the setup first. */
  open(leg: Leg, socket: RelaySocket, setupText: string, hand: (cb: (text: string) => void) => void, door?: Door): void;
  readonly joiner: MeetingJoiner;
  active(): number;
  /** Resolves when every leg is over. */
  settled(): Promise<void>;
  /** Ends every leg now. */
  stop(): Promise<void>;
}

export function createLegTable(deps: LegTableDeps): LegTable {
  const { config, clock, runtime, dialer } = deps;
  const legs = new Map<string, Leg>();
  /** The legs in the table, and those whose call is just being ended. */
  const open = new Set<Leg>();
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
      if (leg.callId === undefined) return;
      await dialer?.hangUp(leg.callId);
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
      leg.heard(false);
      leg.forward?.settle({ reached: 'no' });
      leg.forward?.overNow();
      if (leg.sessionId !== undefined) void runtime.terminate(leg.sessionId, 'meeting_left').catch(() => {});
      else if (leg.relay?.socket.isOpen()) leg.relay.socket.close(1000);
      legs.delete(leg.id);
      deps.unclaim(leg.id);
      if (leg.callId !== undefined) deps.unclaim(leg.callId);
      // A late request of it gets a quiet end, not an error the meeting would hear.
      if (leg.callId !== undefined) deps.ended(leg.id, leg.callId);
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
      } else if (leg.phase === 'talking' && leg.ending !== undefined && leg.ending.at <= now) {
        void finish(leg, { signal: 'ended', hangUp: true });
      } else if (leg.deadline !== undefined && leg.deadline <= now) {
        void finish(leg, {
          hangUp: true,
          ...(leg.wrong && leg.phase === 'settling' ? { result: { state: 'failed', reason: 'bad_target' } } : {}),
          ...(leg.phase === 'closing' && !leg.broke ? {} : { signal: leg.phase === 'bridged' ? 'ended' : 'lost' }),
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

  /** Answers what the bridge asks for, on a line where keys can still be pressed. True when it did. */
  const answer = (leg: Leg, door: Door, ask: BridgeAsk): boolean => {
    const digits = leg.target.dialIn?.digits ?? '';
    if (leg.presses >= MOST_PRESSES) return false;
    leg.presses += 1;
    if (ask === 'name') {
      void door
        .whole(() => door.say(leg.target.displayName))
        .then((said) => {
          if (said && leg.phase !== 'over') door.press('#');
        });
      return true;
    }
    door.press(keysFor(ask, digits));
    return true;
  };

  /** One frame the bridge's side sent before the runner handed over a conversation. */
  const gate = (leg: Leg, text: string): void => {
    if (leg.phase !== 'settling') return;
    const decoded = decodeInbound(text);
    if (!decoded.ok || decoded.message.type !== 'prompt' || !decoded.message.last) return;
    const heard = decoded.message.voicePrompt;
    if (heard.trim() === '') return;
    const said = bridgePrompt(leg.target.platform, heard);
    // It was given what it asked for once more, and refused that too: no third try.
    if (said === 'bad_target' && leg.refused) {
      void finish(leg, { result: { state: 'failed', reason: 'bad_target' }, hangUp: true });
      return;
    }
    const ask = leg.door === undefined ? undefined : bridgeAsk(leg.target.platform, heard);
    if (leg.door !== undefined && ask !== undefined && said !== 'locked' && answer(leg, leg.door, ask)) {
      // What was pressed is taken or not: the wait for that starts again. A bridge that refused once may refuse this
      // too, and says so only after a while: until then it is not in, however soon the bridge falls silent.
      leg.refused ||= leg.wrong || said === 'bad_target';
      leg.wrong = false;
      leg.deadline = undefined;
      const wait = Math.max((config?.settleSeconds ?? 0) * 1000, leg.refused ? ASK_AGAIN_MS : 0);
      if (!leg.waiting) leg.settleAt = clock.now() + wait;
      return;
    }
    switch (said) {
      case 'bad_target':
        if (leg.door !== undefined && leg.presses < 2) {
          leg.wrong = true;
          leg.settleAt = undefined;
          within(leg, ASK_AGAIN_MS);
          return;
        }
        void finish(leg, { result: { state: 'failed', reason: 'bad_target' }, hangUp: true });
        return;
      case 'locked':
        void finish(leg, { result: { state: 'refused', reason: 'locked' }, hangUp: true });
        return;
      case 'waiting':
        leg.waiting = true;
        leg.wrong = false;
        leg.deadline = undefined;
        leg.settleAt = undefined;
        leg.onWaiting();
        return;
      case 'notice':
        // It is still talking: the receptionist does not speak over it.
        if (leg.settleAt !== undefined) leg.settleAt = Math.max(leg.settleAt, clock.now() + BRIDGE_PAUSE_MS);
        return;
      default:
        // Let in: the bridge says so, or somebody speaks. Before any waiting the time decides alone.
        if (leg.waiting) letIn(leg);
    }
  };

  const lineWent = (leg: Leg): MeetingStateSignal => (leg.toldOver ? 'ended' : deps.lineGone);

  // --- the conversation ------------------------------------------------------------

  /** What the bridge says while the receptionist is in the meeting, where it means something for the call. */
  const told = (leg: Leg, heard: string): void => {
    if (saysOver(heard)) leg.toldOver = true;
    if (leg.door !== undefined && !leg.unmuted && bridgeAsk(leg.target.platform, heard) === 'unmute') {
      leg.unmuted = true;
      leg.door.press(UNMUTE_KEYS);
    }
  };

  /** Whether the bridge ended the meeting and keeps the line, or somebody goes on talking after it said so. */
  const goesOn = (leg: Leg, heard: string, whole: boolean): void => {
    if (heard.trim() === '') return;
    const now = clock.now();
    if (!whole) {
      if (leg.ending !== undefined)
        leg.ending.at = Math.max(leg.ending.at, Math.min(now + OVER_QUIET_MS, leg.ending.since + OVER_MOST_MS));
    } else if (endsMeeting(heard)) {
      leg.toldOver = true;
      leg.ending ??= { since: now, at: now + OVER_QUIET_MS };
    } else if (!isFarewell(heard) && !isBridgeSpeech(leg.target.platform, heard)) {
      // Whoever goes on talking is still in the meeting: a line that drops later is dialled again.
      leg.ending = undefined;
      leg.toldOver = false;
    }
  };

  /** The relay as the speech runtime gets it: what the bridge itself says never reaches it. */
  const guestSocket = (leg: Leg, relay: Relay, mayBeHeard: () => boolean): RelaySocket => ({
    onMessage(cb) {
      relay.deliver = (text) => {
        const decoded = decodeInbound(text);
        if (decoded.ok && decoded.message.type === 'prompt')
          goesOn(leg, decoded.message.voicePrompt, decoded.message.last);
        if (
          decoded.ok &&
          decoded.message.type === 'prompt' &&
          (isBridgeSpeech(leg.target.platform, decoded.message.voicePrompt) || endsMeeting(decoded.message.voicePrompt))
        ) {
          if (decoded.message.last) told(leg, decoded.message.voicePrompt);
          return;
        }
        cb(text);
      };
      cb(relay.setupText);
    },
    onClose: (cb) => relay.socket.onClose(cb),
    // The session says its replies, its wait lines and its goodbye by itself: only listening, none of them is heard.
    send(text) {
      if (leg.given || JSON.parse(text).type !== 'text' || mayBeHeard()) relay.socket.send(text);
    },
    close: (code) => relay.socket.close(code),
    isOpen: () => relay.socket.isOpen(),
  });

  /** The last words were said and the stream is closed: the call is over. */
  const streamClosed = (leg: Leg): void =>
    void finish(leg, { hangUp: true, ...(leg.broke ? { signal: lineWent(leg) } : {}) });

  const sessionEnded = (leg: Leg, end: RelayEnd): void => {
    leg.sessionId = undefined;
    leg.end = end;
    if (leg.phase === 'over') return;
    if (end.by === 'caller') {
      // The line went: the bridge hung up, or the meeting put the receptionist out.
      void finish(leg, { signal: lineWent(leg), hangUp: true });
      return;
    }
    // The carrier asks next what to do with the call.
    if (leg.phase === 'talking') {
      leg.phase = end.handoff?.kind === 'forward' ? 'handoff' : 'closing';
      within(leg, end.handoff?.kind === 'forward' ? STEP_WINDOW_MS : CLOSING_WINDOW_MS);
      if (deps.endsWithStream) {
        leg.broke = end.by === 'error';
        if (leg.relay?.gone) streamClosed(leg);
      }
    }
  };

  /** Runs `say`, whose line was given to this way in by the meeting, which knows whether it may be heard. */
  const giving = <T>(leg: Leg, say: () => T): T => {
    leg.given = true;
    try {
      return say();
    } finally {
      leg.given = false;
    }
  };

  /** Says a line now; the last one ends the session, and the carrier then says it and asks what is next. */
  const sayLine = async (leg: Leg, text: string, last: boolean, stands?: () => boolean): Promise<void> => {
    const { sessionId } = leg;
    if (leg.phase !== 'talking' || sessionId === undefined) throw new Error('nobody in the meeting can hear this now');
    if (!last) {
      const session = runtime.session(sessionId);
      if (session === undefined) throw new Error('the call to the meeting is over');
      const say = () => giving(leg, () => session.speak(text));
      if (leg.door === undefined) say();
      else void leg.door.whole(say, stands);
      return;
    }
    await giving(leg, () => runtime.terminate(sessionId, 'meeting_left', { speak: text }));
  };

  const attach = async (leg: Leg, conversation: LiveConversation, contact: ContactRef): Promise<void> => {
    const relay = leg.relay;
    if (leg.phase !== 'joined' || relay === undefined || !relay.socket.isOpen()) {
      throw new Error('the call to the meeting is over');
    }
    const { sessionId, openingLine } = conversation;
    runtime.bindSocket(
      sessionId,
      guestSocket(leg, relay, () => conversation.mayBeHeard?.() ?? true),
    );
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
    if (openingLine === undefined || openingLine === '') return leg.heard(true);
    // Nobody talks over the line that says who this is and what it keeps, where the line can be held.
    const open = () => giving(leg, () => session.speak(openingLine));
    if (leg.door === undefined) open();
    else void leg.door.whole(open).then(leg.heard);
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
      speak: (text, opts) => sayLine(leg, text, opts?.last === true, opts?.stands),
      ...(deps.forwards ? { forward: (targetId: string) => bringIn(leg, targetId) } : {}),
      ...(leg.door === undefined ? {} : { announced: () => leg.announced, interrupt: () => leg.door?.cut() }),
      close: () => finish(leg, { hangUp: true }),
    };
  }

  const known = (leg: Leg, callId: string): void => {
    leg.callId = callId;
    deps.claim(callId);
    deps.called?.(leg, callId);
    leg.onCall?.(callId);
  };

  // --- the joiner ------------------------------------------------------------------------

  const join = async (req: JoinRequest): Promise<JoinResult> => {
    const { meetingId, target, signal, onWaiting } = req;
    if (config === undefined || dialer === undefined || deps.ownNumber === undefined || deps.refusing()) {
      return { state: 'failed', reason: 'provider_error' };
    }
    const why = refusal(target);
    if (why === 'number_not_allowed') return { state: 'refused', reason: 'number_not_allowed' };
    if (why !== undefined || target.dialIn === undefined) return { state: 'failed', reason: 'bad_target' };
    const held = await deps.held?.(req);
    if (held !== undefined) return { state: 'failed', reason: held };
    const id = newOpaqueId();
    const addresses = await deps.addresses({ id });
    if (addresses === undefined) return { state: 'failed', reason: 'provider_error' };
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
      let heard: (whole: boolean) => void = () => {};
      const announced = new Promise<boolean>((settled) => {
        heard = settled;
      });
      const leave = (): void => {
        if (leg.phase === 'over') return;
        void finish(leg, { result: { state: 'refused', reason: 'not_admitted' }, hangUp: true });
      };
      const leg: Leg = {
        id,
        meetingId,
        target,
        placedAt: clock.now(),
        phase: 'calling',
        waiting: false,
        wrong: false,
        refused: false,
        presses: 0,
        unmuted: false,
        toldOver: false,
        broke: false,
        given: false,
        announced,
        heard,
        ...(req.onCall === undefined ? {} : { onCall: req.onCall }),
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
          ...addresses,
          ringSeconds: BRIDGE_RING_SECONDS,
          limitSeconds:
            Math.max(config.maxMinutes, req.stayMinutes ?? 0) * 60 + config.admitWaitSeconds + LIMIT_MARGIN_SECONDS,
        })
        .then(
          (callId) => {
            if (leg.phase === 'over') leg.callId ??= callId;
            else if (leg.callId === undefined) known(leg, callId);
            if (leg.phase === 'over') deps.ended(leg.id, leg.callId ?? callId);
          },
          (error) => {
            deps.warn(error, 'a call to a meeting could not be started');
            const reason = error instanceof MeetingDialError && error.full ? 'no_line_free' : 'provider_error';
            void finish(leg, { result: { state: 'failed', reason }, hangUp: false });
          },
        )
        .finally(placedNow);
    });
  };

  const joiner: MeetingJoiner = {
    abilities: Object.freeze({ can_wait: true, labels_speakers: false, reports_participants: false }),
    canJoin: (target) => config !== undefined && deps.ownNumber !== undefined && refusal(target) === undefined,
    join,
    async leave(meetingId: string, reason: LeaveReason) {
      const leg = byMeeting(meetingId);
      if (leg === undefined) return;
      // The last words are still being spoken: the call ends once they were.
      const byItself = reason === 'outcome' || reason === 'asked_to_leave';
      if (leg.phase === 'closing' || (byItself && leg.phase === 'talking')) {
        leg.phase = 'closing';
        within(leg, CLOSING_WINDOW_MS);
        await leg.done;
        return;
      }
      await finish(leg, { hangUp: true });
    },
  };

  const openStream: LegTable['open'] = (leg, socket, setupText, hand, door) => {
    if (leg.phase !== 'digits' && leg.phase !== 'fallback_wait') {
      socket.close(WS_POLICY_VIOLATION);
      return;
    }
    const relay: Relay = { socket, setupText };
    leg.relay = relay;
    leg.replay = undefined;
    if (door !== undefined) leg.door = door;
    const first = leg.phase === 'digits';
    leg.deadline = undefined;
    if (first) {
      // The stream opens once the last tone was sent: the gate counts from here.
      leg.phase = 'settling';
      leg.settleAt = clock.now() + (config?.settleSeconds ?? 0) * 1000;
    } else {
      leg.phase = 'joined';
      within(leg, ATTACH_WINDOW_MS);
      leg.forward?.settle({ reached: 'no' });
    }
    let opening = true;
    hand((text) => {
      // The first frame is the setup, kept above for the speech runtime.
      if (opening) opening = false;
      else if (relay.deliver !== undefined) relay.deliver(text);
      else gate(leg, text);
    });
    socket.onClose(() => {
      relay.gone = true;
      if (leg.relay !== relay || leg.sessionId !== undefined || leg.phase === 'over') return;
      // With a conversation the session reports this; before one, the line simply went.
      if (leg.phase === 'settling' || leg.phase === 'joined') {
        void finish(leg, { signal: lineWent(leg), hangUp: true });
      } else if (leg.phase === 'closing' && deps.endsWithStream) streamClosed(leg);
    });
  };

  return {
    legs,
    known,
    within,
    byMeeting,
    finish,
    lineWent,
    open: openStream,
    joiner,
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
