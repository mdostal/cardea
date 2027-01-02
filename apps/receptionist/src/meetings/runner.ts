// The meeting runner (j3-meeting-join-contract, plan section 4.2): the only code that calls a
// meeting joiner, and the code that calls the conversation host for a meeting (an adapter never does).
// For one meeting it:
// 1. asks each joiner, in order, whether it takes the target (`canJoin`, offline) and works down the list until one
//    is in (PANT-4311). A person's no ends all of them: a meeting that said no is never retried another way. The one
//    before is out before the next starts, and `mayEnter` is asked before each: two are never in at once. A
//    connection that drops goes back in the same way as often as that allows, then by the ways after it;
// 2. bounds the wait to be let in with `admit_wait_seconds`, then aborts and leaves with `waited_out`;
// 3. on `joined`, calls `ConversationHost.begin` with the meeting's contact; the opening line is the
//    fixed announcement and purpose, spoken by code. When `begin` refuses, the joiner leaves without a word;
// 4. runs the conversation through the shared text session, or hands it once to the joiner's runtime.
//    When the outcome is to bring the operator in, it has the way in ring them, or, on one that cannot,
//    asks them to join and waits; if nobody comes, a second conversation takes a message, and both are
//    one record;
// 5. repeats the announcement when the meeting's behaviour says it is due (behaviour/behaviour.ts);
// 6. leaves by the fixed rules (behaviour/leave-rules.ts), on request, at the conversation's outcome, for
//    the operator or a drain, or when the joiner reports the end: it says one fixed leaving line where it
//    still can, finishes the session and calls `leave`;
// 7. publishes a `meeting.state` and writes the store at each change;
// 8. follows breakout rooms on a text way in that reports them (`onRoom`): each room is one
//    conversation of the same meeting, finished when the receptionist leaves the room and begun, with
//    the opening line, when it is in the next one. A room it does not get to ends the meeting
//    (`room_failed`): it never stays in a room it was not sent to without saying so.
//
// Trust rules: a join result is validated, so platform text never gets in; events, store rows and
// log entries hold ids and enums only, never the link, the dial-in digits or a speaker label. The
// display name is built here, `<receptionist name> (AI assistant)`; a caller cannot pass another.

import type { ConversationHost, EndHow, LiveConversation, MessageAfterForward } from '../contracts/channel.js';
import {
  AI_ASSISTANT_SUFFIX,
  FALLBACK_FAILURES,
  type JoinFailure,
  type JoinRefusal,
  type JoinResult,
  JoinResultSchema,
  type LeaveReason,
  type MeetingEnd,
  MeetingEndSchema,
  type MeetingJoiner,
  type MeetingJoinTarget,
  MeetingJoinTargetSchema,
  type MeetingMedia,
  type MeetingRoomAllowChange,
  type MeetingRoomSignal,
  PERSON_REFUSALS,
  type TextMeetingMedia,
} from '../contracts/meeting.js';
import type { CallOutcome } from '../contracts/outcome.js';
import type { ConversationEventBus } from '../events/bus.js';
import type { ForwardReports } from '../events/instrument.js';
import { type HearingCause, MEETING_PEOPLE_MAX, type MeetingState, untrustedText } from '../events/types.js';
import { NAMELESS_ASSISTANT } from '../store/answers-for.js';
import type { OperatorOutput } from '../takeover/service.js';
import { ASKED_TO_END, ASKED_TO_LEAVE, createMeetingBehaviour, type MeetingBehaviour } from './behaviour/behaviour.js';
import type { OperatorSign } from './behaviour/commands.js';
import { DEFAULT_MAX_MINUTES, leaveRule, SILENT_MS } from './behaviour/leave-rules.js';
import {
  MEETING_AUDIO_REJOIN_LINE,
  meetingGaveUpLine,
  meetingLeavingLine,
  meetingOperatorAskedLine,
  roomPictureAllowedLine,
  roomPictureAskLine,
} from './behaviour/lines.js';
import { moderator, type RoomResult, type Tool, type ToolRequest, type ToolResult, tools } from './call-tools.js';
import { looksLikeReply } from './companion/replies.js';
import {
  type CompanionSit,
  companionAsk,
  companionLines,
  LATE_ARRIVAL_GAP_MS,
  quietMedia,
} from './companion/sit-in.js';
import { type MeetingSource, meetingContact } from './contact.js';
import { createDeafWatch, NO_WORDS_MS } from './deaf.js';
import { createHearingMonitor, type HearingChange } from './hearing.js';
import type { MeetingStorePort, StoredMeetingRunState } from './store-port.js';
import { startTextSession, type TextSession, type TextSessionDeps, type TextSessionTimers } from './text-session.js';
import { createVoiceGate, type GatedMedia, type GatedTextMedia, LineRefused } from './voice-gate.js';
import type { MayEnter } from './way-claims.js';
import { RENEW_MS } from './ways-live.js';
import { type Welcome, welcomeRoom } from './welcome.js';

/** The default bound on the wait to be let in (`meetings.admit_wait_seconds`). */
export const DEFAULT_ADMIT_WAIT_SECONDS = 300;
/** How long the one rejoin after a dropped connection may take (`meetings.rejoin_seconds`, PANT-2764). */
export const DEFAULT_REJOIN_SECONDS = 30;
/** Before each go back in: the first at once, then after a while, for what broke may need one. */
/** States told on top of where the meeting is, never in its place. */
const ON_TOP: readonly MeetingState[] = [
  'hearing_lost',
  'hearing_restored',
  'camera_lost',
  'camera_restored',
  'listening_stopped',
  'waiting_for_guest',
  'guest_arrived',
];
const REJOIN_PAUSES_MS = [0, 10_000, 30_000];
const MINUTE_MS = 60_000;
/** How long the meeting waits for an operator who was asked to join (`meetings.operator_wait_seconds`). */
export const DEFAULT_OPERATOR_WAIT_SECONDS = 120;
/** How often the leave rules and the announcement are looked at. */
const RULES_TICK_MS = 1000;

/** The runner's clock: the time for store rows, and timers for the admit wait and the silence tick. */
export interface MeetingRunnerClock extends TextSessionTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** One joiner in the configured order, with its channel adapter id. */
export interface OrderedJoiner {
  id: string;
  joiner: MeetingJoiner;
  /**
   * The same way in as it is set up now, where a settings change replaces it while a meeting runs (the phone channel):
   * a rejoin goes through that one, for the one before takes nothing new. Undefined when there is none any more.
   */
  current?(): Promise<MeetingJoiner | undefined>;
}

/** One log entry: ids and enums only. */
export interface MeetingLogEntry {
  msg: 'meeting.state';
  audio?: import('../contracts/meeting.js').MeetingAudioMetric;
  meetingId: string;
  state: MeetingState;
  joinerId?: string;
  reason?: string;
  room?: number;
}

/** What came of one way into a meeting, for the operator: a closed word only. */
export interface WayTried {
  joinerId: string;
  /** `waiting`: it is at the door now, and what came of that follows. */
  came: 'joined' | 'waiting' | 'dropped' | 'cannot_take' | 'only_listens' | JoinRefusal | JoinFailure;
}

export interface MeetingRunnerDeps {
  /**
   * Asked before every way that starts, also the same one again (way-claims.ts): `no` after a person's objection,
   * `taken` while another way into this meeting is live. Left out, nothing else can be.
   */
  mayEnter?(joinerId: string): Promise<MayEnter>;
  /** Told what came of each way, in order. */
  onWay?(tried: WayTried): void;
  presence?: import('./cover/presence.js').OperatorPresence;
  /**
   * Cover for me (s19-step-in, G7): true while the countdown or the operator's "wait" runs and somebody besides the
   * assistant is there. The quiet leave rule is held then; being alone still sends it away.
   */
  holdsQuiet?: () => boolean;
  offers?: (tool: Tool) => boolean;
  allowed?: (tool: Tool) => boolean;
  duplex?(): Promise<TextSessionDeps['duplex']>;
  /** Which of the people there is the operator (PANT-4524), and who hears that they tapped "This is me". */
  operatorSign?: { now(): OperatorSign; onTap(cb: () => void): void };
  onRuntimeEvent?(sessionId: string, event: import('../contracts/index.js').RuntimeEvent): void;
  /** The receptionist (the bus scope). */
  scopeId: string;
  /** The receptionist's own name, from its configuration. */
  receptionistName: string;
  /** Whom the receptionist answers for, from its configuration. */
  answersFor: string;
  /** Operator's configured display name (`meetings.display_name`); undefined adds `(AI assistant)`. */
  displayName?: string;
  /** Operator's configured opening line (`meetings.opening_line`). */
  openingLine?: string;
  waitForPeople?: boolean;
  expectedGuests?: number;
  /** The receptionist's contact salt. */
  salt: string;
  joiners: readonly OrderedJoiner[];
  clock: MeetingRunnerClock;
  store: MeetingStorePort;
  host: ConversationHost;
  /** `publishPeople` sends who is on to the operator's call screen (s24-screen-shell); without it, nothing is sent. */
  events: Pick<ConversationEventBus, 'publishMeeting' | 'subscribe'> &
    Partial<Pick<ConversationEventBus, 'publishPeople'>>;
  admitWaitSeconds?: number;
  operatorWaitSeconds?: number;
  /**
   * `meetings.rejoin_seconds` (PANT-2764): after the joiner reports a dropped connection (`lost`), the run
   * joins once more with the same joiner within this many seconds. 0 never rejoins. A removal never rejoins:
   * that is the host's decision.
   */
  rejoinSeconds?: number;
  /** `meetings.max_minutes`. */
  maxMinutes?: () => number;
  /**
   * `meetings.guest_wait_minutes` (PANT-4933): hosting, it waits this long for the first person after it was let
   * in; null waits until the booked end, and without one for its longest stay.
   */
  guestWaitMinutes?: () => number | null;
  /** `meetings.guest_alert_minutes`: after this long without a person the owner is told once (0 never). */
  guestAlertMinutes?: () => number;
  /** For the owner, once: it hosts the meeting and nobody came since `since`, when it was let in. */
  onNoGuest?: (news: { since: number; waitsUntil?: number }) => void;
  /** It only takes notes: with somebody there it stays to the end (PANT-4249, behaviour/leave-rules.ts). */
  onlyNotes?: () => boolean;
  /** It was sent there only for notes, so a way that cannot answer will do (`onlyNotes` by default). */
  sentForNotes?: () => boolean;
  /** It only listened at some time in this meeting: it stays by those leave rules to the end (`onlyNotes` by default). */
  listened?: () => boolean;
  onKnocks?: import('../contracts/meeting.js').JoinRequest['onKnocks'];
  onSpeech?: TextSessionDeps['onSpeech'];
  /** Told of each fixed line said outside a turn, for the transcript and the event stream. */
  onSaid?: (sessionId: string, line: string) => void;
  /** Told of each line of the opening and the welcome as it is said, for the transcript only (PANT-4927). */
  onOpening?: (sessionId: string, line: string) => void;
  /** True while nothing may be said over somebody: an operator is speaking through the receptionist. */
  holds?: (sessionId: string) => boolean;
  /** The sound of the meeting may be kept (PANT-4250): the way in gets ready to hand it over. */
  keepSound?: boolean;
  /** The operator allowed this meeting the phone account's last call (PANT-4256). */
  lastCall?: boolean;
  /** It was in this meeting before the service was cut off: by phone it may come back to an empty room. */
  cameBack?: boolean;
  /** Told the phone company's id of each call into the meeting. */
  onCall?: (meetingId: string, callId: string) => void;
  /** Everybody there has been told what is kept. */
  onAnnounced?: (meetingId: string) => void;
  /** For the owner, who hears it once (PANT-4301): it hears nobody, gave up, or did not get back in. */
  onDeaf?: (news: DeafNews) => void;
  /** A stretch in which nothing was heard began at `since`, or is over: for the call's record. */
  onUnheard?: (stretch: { since: number; until?: number }) => void;
  /** Whether its sound is being kept now. */
  soundKept?: (meetingId: string) => boolean;
  /** Somebody asked to stop recording while it only sat in, where no conversation hears it, in these words. */
  onStopAsked?: (meetingId: string, words: string) => void;
  /** Publishes the steps of bringing the operator in. */
  forwards?: ForwardReports;
  log?: (entry: MeetingLogEntry) => void;
  /**
   * How long a text way in may hear nothing while captions are off, or while somebody else is shown
   * speaking, before the operator and the room are told (PANT-2804). Default 20 seconds.
   */
  hearingLostSeconds?: number;
  /**
   * Called once, before the conversation is ended, with why the receptionist leaves: the conversation's
   * record is written as it ends. A conversation that ends by itself is recorded before this is called.
   */
  onLeaving?: (meetingId: string, reason: LeaveReason) => void;
  /**
   * Called once when a text way in is in the meeting and its first conversation began (networking mode's
   * intro, PANT-2766). The media is shared: add listeners, never replace them.
   */
  onText?: (meetingId: string, media: TextMeetingMedia) => void;
  /**
   * Told each change of who allowed their own video into the room picture (s20-guest-allow), for the event
   * stream. Only a text way in that takes room pictures has any.
   */
  onRoomAllow?: (sessionId: string, change: MeetingRoomAllowChange) => void;
}

/** What the owner is told about a meeting it hears nobody in, and since when (PANT-4301). */
export interface DeafNews {
  /** `no_words`: nothing says that it is deaf, only that no word came for long with several people there. */
  kind: 'cannot_hear' | 'gave_up' | 'not_back' | 'no_words';
  since: number;
}

/** Why the run is stopped from outside: the operator, the operator taking over, or the service draining. */
export type MeetingStop = Extract<LeaveReason, 'operator' | 'handed_over' | 'drain' | 'scheduled_end' | 'lost'>;

/** How often it is asked whether a way is free, `RENEW_MS` apart. */
const ASK_TIMES = 6;

/** What a way that may not start came to. */
const NOT_FREE = { kept_out: 'kept_out', taken: 'already_there', unsure: 'not_checked' } as const;

/** What a run is asked to join. The display name is not the caller's to choose. */
export type MeetingRunTarget = Omit<MeetingJoinTarget, 'displayName'> & { displayName?: string };

export interface MeetingRunRequest {
  meetingId: string;
  source: MeetingSource;
  target: MeetingRunTarget;
  /** When the meeting is over by its invitation, in ms. */
  scheduledEnd?: number;
  /**
   * How the receptionist behaves in this meeting, already put around the conversations of `host` (inside
   * their recording). Absent, the runner makes the default one and puts it around them itself.
   */
  behaviour?: MeetingBehaviour;
}

export type MeetingRunResult =
  | { state: 'ended'; reason: LeaveReason; joinerId: string }
  | { state: 'failed'; reason: JoinRefusal | JoinFailure | 'cancelled'; joinerId?: string };

/** How one stay in the meeting ends: as the run does, or dropped, to be joined again (PANT-2764). */
type StayResult = MeetingRunResult | { state: 'dropped'; joinerId: string };

export interface MeetingRun {
  tool?: (input: ToolRequest) => Promise<ToolResult>;
  readonly meetingId: string;
  /**
   * Leaves the meeting. Idempotent; resolves when it is done. An operator's stop of a join still under
   * way ends with the reason `cancelled`.
   */
  leave(reason: MeetingStop): Promise<MeetingRunResult>;
  /** The text session, while one runs: operator takeover speaks through its `output`. */
  textSession(): TextSession | undefined;
  /** Whether the way in can say a line outside a turn. */
  speaks(): boolean;
  /** The operator's lines, and their end of the conversation: the receptionist then leaves the meeting. */
  readonly output: Pick<OperatorOutput, 'speak' | 'terminate'>;
  /**
   * Stays in the meeting as the operator's internal assistant (s18-sit-in): the conversation is handed over and
   * ended without a word, and the assistant announces itself once and listens, saying nothing else. False when
   * this way in cannot (it has no text media, or it is leaving or between rooms); the caller then leaves.
   */
  sitIn(sit: CompanionSit): Promise<boolean>;
  /**
   * Says the operator's own line word for word while the assistant sits in (s18-operator-replies, "say: …"): the
   * operator's word, never the assistant's, so it passes the gate that holds the assistant to its three lines.
   * False when it does not sit in, or the run is over.
   */
  companionSay?(line: string): Promise<boolean>;
  /**
   * Says or posts a room line the outside step wrote, once speak-up let it go (s18-speak-up): a code-started turn of
   * this seat only, past the gate that holds the assistant to its three lines. False when it does not sit in, the run
   * is over, or the way in cannot post to the chat.
   */
  companionRoomLine?(text: string, via: 'voice' | 'chat'): Promise<boolean>;
  readonly done: Promise<MeetingRunResult>;
}

export interface MeetingRunner {
  start(request: MeetingRunRequest): MeetingRun;
}

/** The display name every link join uses. When the operator set one, no "(AI assistant)" suffix is added. */
export function meetingDisplayName(receptionistName: string, customDisplayName?: string): string {
  const custom = customDisplayName?.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (custom) return custom;
  const name = receptionistName.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Receptionist';
  if (name === NAMELESS_ASSISTANT) return 'AI assistant';
  return `${name} ${AI_ASSISTANT_SUFFIX}`;
}

const isMeetingEnd = (value: string): value is MeetingEnd => MeetingEndSchema.safeParse(value).success;

/** How a leave reason ends the conversation's record. */
function endHowFor(reason: LeaveReason): EndHow {
  if (reason === 'operator' || reason === 'handed_over') return { by: 'operator_ended' };
  // The meeting ended it: for the record of a conversation, the other side hung up.
  return isMeetingEnd(reason) ? { by: 'caller_hung_up' } : { by: 'engine' };
}

const STOPPED = Symbol('stopped');

const isPersonsNo = (reason: string): boolean => (PERSON_REFUSALS as readonly string[]).includes(reason);

/** In the meeting by this way. */
interface InAWay {
  entry: OrderedJoiner;
  media: MeetingMedia;
}

/**
 * Who is on, for the operator's call screen (s24-screen-shell): the whole roster as one `meeting.people`, sent
 * only when it changed. Names are outside text; the first `MEETING_PEOPLE_MAX` are sent, the count says the rest.
 */
function peoplePublisher(deps: MeetingRunnerDeps, meetingId: string) {
  const publishPeople = deps.events.publishPeople;
  if (publishPeople === undefined) return undefined;
  let last = '';
  return (names: readonly string[], complete: boolean, recorders: number) => {
    const shown = names.slice(0, MEETING_PEOPLE_MAX).map((name) => untrustedText(name, 'party'));
    const now = deps.operatorSign?.now();
    // Somebody the page does not list cannot be pointed at there.
    const listed = now?.n !== undefined && now.n < MEETING_PEOPLE_MAX ? { n: now.n } : {};
    const me =
      now === undefined
        ? undefined
        : {
            sign: now.sign,
            named: now.named,
            ...listed,
            ...(now.liftRefused === true ? { liftRefused: true } : {}),
          };
    const key = JSON.stringify([shown, complete, recorders, names.length, me]);
    if (key === last) return;
    last = key;
    try {
      publishPeople({
        scopeId: deps.scopeId,
        meetingId,
        type: 'meeting.people',
        audience: 'operator_only',
        data: {
          people: Math.min(names.length, 999),
          recorders: Math.min(recorders, 999),
          complete,
          ...(me === undefined ? {} : { operator: me }),
        },
        untrusted: Object.fromEntries(shown.map((text, n) => [`names[${n}]`, text])),
      });
    } catch {
      // An invalid event is counted by the bus and dropped; it never fails a meeting.
    }
  };
}

export function createMeetingRunner(deps: MeetingRunnerDeps): MeetingRunner {
  const admitWaitMs = (deps.admitWaitSeconds ?? DEFAULT_ADMIT_WAIT_SECONDS) * 1000;
  const operatorWaitMs = (deps.operatorWaitSeconds ?? DEFAULT_OPERATOR_WAIT_SECONDS) * 1000;
  const rejoinMs = Math.max(0, deps.rejoinSeconds ?? DEFAULT_REJOIN_SECONDS) * 1000;

  return {
    start(request) {
      const { meetingId } = request;
      const behaviour =
        request.behaviour ??
        createMeetingBehaviour({
          names: {
            receptionistName: deps.receptionistName,
            answersFor: deps.answersFor,
            ...(deps.openingLine === undefined ? {} : { openingLine: deps.openingLine }),
          },
          clock: deps.clock,
          listen: 'conversation',
        });
      const host = request.behaviour === undefined ? behaviour.wrap(deps.host) : deps.host;
      const stopper = new AbortController();
      let stopReason: MeetingStop | undefined;
      /** The reason of a run stopped before its conversation began. */
      const stoppedJoin = (): LeaveReason =>
        stopReason === 'drain' || stopReason === 'lost' ? stopReason : 'cancelled';
      /** Another Cardea is in there in its place: it goes without a word and leaves the room as it is. */
      const takenOver = () => stopReason === 'lost';
      let unsubscribeAnswer: (() => void) | undefined;
      let unsubscribeRoom: (() => void) | undefined;
      let session: TextSession | undefined;
      let leaving: Promise<MeetingRunResult> | undefined;
      let tool: MeetingRun['tool'];
      let leaveNow: ((reason: LeaveReason) => Promise<StayResult>) | undefined;
      let sitInNow: ((sit: CompanionSit) => Promise<boolean>) | undefined;
      let companionSayNow: ((line: string) => Promise<boolean>) | undefined;
      let companionRoomLineNow: ((text: string, via: 'voice' | 'chat') => Promise<boolean>) | undefined;
      let inside: GatedMedia | undefined;
      /** Every line said in the meeting passes here: only listening, it says no more than it has to (PANT-4301). */
      const gate = createVoiceGate(behaviour.listens, behaviour.answerStands);
      const ungate = behaviour.onListens(gate.changed);
      /** How often it went back in after a dropped connection (PANT-2764, PANT-4256). */
      let rejoined = 0;
      /** The ways that may still be tried, in order; one that was tried first is not in it any more. */
      const ways: OrderedJoiner[] = [];
      const mostRejoins = ({ joiner }: OrderedJoiner) => (rejoinMs > 0 ? (joiner.rejoins?.times ?? 1) : 0);
      /** When somebody was last heard, on whichever connection. */
      let lastHeard: number | undefined;
      /**
       * Whether a meeting by phone, where nobody can be counted, still runs: until its planned end, and after it
       * while somebody was heard in the last minutes. A way in that sees people needs no such guess.
       */
      const stillRuns = () => {
        const now = deps.clock.now();
        if (request.scheduledEnd === undefined || now < request.scheduledEnd) return true;
        return lastHeard !== undefined && now < lastHeard + SILENT_MS;
      };
      /** When it first came in: its longest stay counts from there, however often the line dropped. */
      let cameIn: number | undefined;
      /** What it does when it hears nobody (PANT-4301), across its stays in the meeting. */
      const deaf = createDeafWatch(() => deps.clock.now());
      /** Leaving to come back because it hears nobody: since when. */
      let deafSince: number | undefined;
      /** The people in this meeting have heard the whole opening: another way goes on from there (PANT-4311). */
      let opened = false;
      /** What says that it is deaf now. */
      let deafFor: HearingCause | undefined;
      /** The owner was told once that no word came for long (`no_words`). */
      let wordlessTold = false;
      /** A person came while it hosted, on whichever connection (PANT-4933): from then on silence counts. */
      let guestCame = false;
      /** The owner was told once that the guest has not come. */
      let noGuestTold = false;

      let roomResult: RoomResult | undefined;
      let currentState: MeetingState = 'joining';
      const publish = (
        state: MeetingState,
        extra: Pick<MeetingLogEntry, 'joinerId' | 'reason' | 'audio' | 'room'> = {},
      ) => {
        if (!ON_TOP.includes(state)) currentState = state;
        const data = {
          state,
          ...(state === 'left' && roomResult ? { roomResult } : {}),
          ...(extra.audio ? { audio: extra.audio } : {}),
          ...(extra.joinerId === undefined ? {} : { joinerId: extra.joinerId }),
          ...(extra.reason === undefined ? {} : { reason: extra.reason }),
          ...(extra.room === undefined ? {} : { room: extra.room }),
        };
        try {
          deps.events.publishMeeting({
            scopeId: deps.scopeId,
            meetingId,
            type: 'meeting.state',
            data: data as Parameters<typeof deps.events.publishMeeting>[0]['data'],
          });
        } catch {
          // An invalid event is counted by the bus and dropped; it never fails a meeting.
        }
        deps.log?.({ msg: 'meeting.state', meetingId, ...data });
      };
      const store = async (
        state: StoredMeetingRunState,
        extra: { joinerId?: string; reason?: JoinRefusal | JoinFailure | LeaveReason } = {},
      ) => {
        await deps.store
          .record({ scopeId: deps.scopeId, meetingId, state, ...extra, at: deps.clock.now() })
          .catch(() => {});
      };

      /**
       * Joins with one joiner, bounded by the admit wait (or `waitMs`, for a rejoin) and by a leave asked for
       * meanwhile. A wait that runs out is `waited_out`.
       */
      async function joinOnce(
        entry: OrderedJoiner,
        target: MeetingJoinTarget,
        waitMs = admitWaitMs,
        lastCall = deps.lastCall === true,
      ): Promise<JoinResult | { state: 'stopped'; reason: LeaveReason }> {
        const abort = new AbortController();
        let timedOut = false;
        let waited = false;
        const timer = deps.clock.setTimeout(() => {
          timedOut = true;
          abort.abort();
        }, waitMs);
        const onStop = () => abort.abort();
        stopper.signal.addEventListener('abort', onStop, { once: true });
        const stopped = new Promise<typeof STOPPED>((resolve) => {
          if (abort.signal.aborted) resolve(STOPPED);
          abort.signal.addEventListener('abort', () => resolve(STOPPED), { once: true });
        });
        const joining = Promise.resolve()
          .then(() =>
            entry.joiner.join({
              ...(deps.onKnocks ? { onKnocks: deps.onKnocks } : {}),
              meetingId,
              target,
              signal: abort.signal,
              ...(deps.keepSound === true ? { keepSound: true } : {}),
              ...(lastCall ? { lastCall: true } : {}),
              ...(deps.maxMinutes === undefined ? {} : { stayMinutes: deps.maxMinutes() }),
              onCall: (callId) => deps.onCall?.(meetingId, callId),
              onWaiting: () => {
                if (waited || abort.signal.aborted) return;
                waited = true;
                publish('waiting', { joinerId: entry.id });
                deps.onWay?.({ joinerId: entry.id, came: 'waiting' });
              },
            }),
          )
          .then(
            (raw): JoinResult => {
              const parsed = JoinResultSchema.safeParse(raw);
              // A result that is not one of the three, or carries anything else, is the provider's error.
              return parsed.success ? parsed.data : { state: 'failed', reason: 'provider_error' };
            },
            (): JoinResult => ({ state: 'failed', reason: 'provider_error' }),
          );
        try {
          const settled = await Promise.race([joining, stopped]);
          if (settled !== STOPPED && !abort.signal.aborted) return settled;
          // Aborted: whatever the join still brings is let go of, and a media it opened is closed.
          void joining.then((late) => (late.state === 'joined' ? late.media.close() : undefined)).catch(() => {});
          if (settled !== STOPPED && settled.state === 'joined') void settled.media.close().catch(() => {});
          return { state: 'stopped', reason: timedOut ? 'waited_out' : stoppedJoin() };
        } finally {
          deps.clock.clearTimeout(timer);
          stopper.signal.removeEventListener('abort', onStop);
        }
      }

      async function run(): Promise<MeetingRunResult> {
        const parsedTarget = MeetingJoinTargetSchema.safeParse({
          ...request.target,
          displayName: meetingDisplayName(deps.receptionistName, deps.displayName),
          asWritten: deps.displayName?.trim() ? true : undefined,
        });
        if (!parsedTarget.success) return none();
        const target = parsedTarget.data;
        for (const entry of deps.joiners) {
          let takes = false;
          try {
            takes = entry.joiner.canJoin(target);
          } catch {}
          if (takes) ways.push(entry);
          else deps.onWay?.({ joinerId: entry.id, came: 'cannot_take' });
        }
        if (ways.length === 0) return none();
        let way = await nextWay(target);
        while ('media' in way) {
          const stay = await inMeeting(way.entry, way.media);
          if (stay.state !== 'dropped') return stay;
          // Leaving to come back because it hears nobody is no broken way (PANT-4301).
          if (deafSince === undefined) deps.onWay?.({ joinerId: way.entry.id, came: 'dropped' });
          way = await rejoin(way.entry, target);
        }
        return way;
      }

      async function none(): Promise<MeetingRunResult> {
        publish('failed', { reason: 'bad_target' });
        await store('failed', { reason: 'bad_target' });
        return { state: 'failed', reason: 'bad_target' };
      }

      /**
       * Joins by the first way left that gets in, and answers how the last one failed when none does. Nothing more is
       * tried after a person's no, when somebody stops the run, or while something else is live in this meeting.
       * `dropped`: it was in there before, and the meeting goes on as the same one.
       */
      async function nextWay(target: MeetingJoinTarget, dropped = false): Promise<InAWay | MeetingRunResult> {
        for (;;) {
          const entry = ways.shift();
          if (entry === undefined) return none();
          if (!mayUse(entry)) {
            deps.onWay?.({ joinerId: entry.id, came: 'only_listens' });
            continue;
          }
          const lost = dropped ? { reason: 'lost' as const } : {};
          let told = false;
          const onItsWay = async () => {
            if (told) return;
            told = true;
            publish(dropped ? 'rejoining' : 'joining', { joinerId: entry.id, ...lost });
            await store('joining', { joinerId: entry.id, ...lost });
          };
          const free = await whether(entry, onItsWay);
          // Stopped before it could go in, it was on its way all the same, and ends as such.
          if (free === 'yes' || stopper.signal.aborted) await onItsWay();
          const result: JoinResult | { state: 'stopped'; reason: LeaveReason } =
            free === 'yes'
              ? await joinOnce(entry, target)
              : stopper.signal.aborted
                ? { state: 'stopped', reason: stoppedJoin() }
                : free === 'no'
                  ? { state: 'refused', reason: 'not_admitted' }
                  : { state: 'failed', reason: NOT_FREE[free] };
          if (result.state === 'joined') {
            rejoined = 0;
            // The people there know it: it goes on as it was, with no second introduction (PANT-4301).
            if (dropped && opened) behaviour.comingBack();
            else behaviour.opensAnew();
            deps.onWay?.({ joinerId: entry.id, came: 'joined' });
            return { entry, media: result.media };
          }
          const waitedOut = result.state === 'stopped' && result.reason === 'waited_out';
          if (waitedOut) deps.onWay?.({ joinerId: entry.id, came: 'waited_out' });
          else if (result.state !== 'stopped') deps.onWay?.({ joinerId: entry.id, came: result.reason });
          let out = true;
          const goesOn =
            more() &&
            free === 'yes' &&
            !stopper.signal.aborted &&
            (waitedOut || (result.state !== 'stopped' && !isPersonsNo(result.reason)));
          // It is out before the next one goes in. One that cannot say so ends the list: two at once is worse.
          if (result.state === 'stopped' || goesOn) {
            out = await isOut(entry, result.state === 'stopped' ? result.reason : 'lost');
          }
          if (goesOn && out && !stopper.signal.aborted && (!dropped || stillRuns())) continue;
          if (result.state === 'stopped' || dropped) {
            const reason: LeaveReason =
              result.state === 'stopped' && !(dropped && waitedOut)
                ? result.reason
                : isPersonsNo(result.reason) && !(dropped && free === 'no')
                  ? 'not_admitted'
                  : 'lost';
            publish('left', { joinerId: entry.id, reason });
            await store('ended', { joinerId: entry.id, reason });
            return { state: 'ended', reason, joinerId: entry.id };
          }
          publish('failed', { joinerId: entry.id, reason: result.reason });
          await store('failed', { joinerId: entry.id, reason: result.reason });
          return { state: 'failed', reason: result.reason, joinerId: entry.id };
        }
      }

      /** A way that only listens is for a meeting in which only notes are taken, as it is chosen at that moment. */
      const mayUse = ({ joiner }: OrderedJoiner) =>
        joiner.abilities.listens_only !== true || (deps.sentForNotes ?? deps.onlyNotes)?.() === true;
      const more = () => ways.some(mayUse);
      const isOut = (entry: OrderedJoiner, reason: LeaveReason) =>
        entry.joiner.leave(meetingId, reason).then(
          () => true,
          () => false,
        );

      /**
       * Whether this way may start now. While that cannot be found out it is asked again, for about a minute. `waits` is
       * told of that first: whoever asked for the join does not wait for it, and can stop it.
       */
      const whether = async (entry: OrderedJoiner, waits?: () => Promise<void>): Promise<MayEnter> => {
        for (let asked = 1; ; asked += 1) {
          const may = await (deps.mayEnter?.(entry.id).catch(() => 'unsure' as const) ?? 'yes');
          if (may !== 'unsure' || asked === ASK_TIMES || stopper.signal.aborted) return may;
          await waits?.();
          await pause(RENEW_MS);
        }
      };

      /**
       * Goes back in after the joiner reported a dropped connection (PANT-2764): the same joiner, once within `rejoinMs`,
       * or as often and as long as the joiner says (`rejoins`: by phone three times, PANT-4256), and then by the ways
       * after it (PANT-4311). When none gets in the meeting ends `lost` (or `not_admitted`, when somebody refused it),
       * and the notetaker fallback is offered from there. Each go has a wait of its own before it, and none begins once
       * the meeting is over by its plan. Hearing nobody it comes back the same way, once and at once, and uses up none of
       * those goes (PANT-4301); only when that fails is it out, and the ways after it have their turn. There is one of
       * these at a time, whatever it left for, so two joins never run beside each other.
       */
      async function rejoin(entry: OrderedJoiner, target: MeetingJoinTarget): Promise<InAWay | MeetingRunResult> {
        const since = deafSince;
        deafSince = undefined;
        if (since !== undefined) behaviour.comingBack();
        const came = await goBack(entry, target, since);
        if (since !== undefined && !('media' in came) && stopReason === undefined)
          deps.onDeaf?.({ kind: 'not_back', since });
        return came;
      }

      async function goBack(
        entry: OrderedJoiner,
        target: MeetingJoinTarget,
        since: number | undefined,
      ): Promise<InAWay | MeetingRunResult> {
        const waitMs = entry.joiner.rejoins === undefined ? rejoinMs : entry.joiner.rejoins.waitSeconds * 1000;
        const end = async (reason: LeaveReason): Promise<MeetingRunResult> => {
          publish('left', { joinerId: entry.id, reason });
          await store('ended', { joinerId: entry.id, reason });
          return { state: 'ended', reason, joinerId: entry.id };
        };
        while (since !== undefined || rejoined < mostRejoins(entry)) {
          if (since === undefined) {
            await pause(REJOIN_PAUSES_MS[rejoined] ?? 0);
            rejoined += 1;
          }
          // A stop asked for while it was leaving: nothing is joined again.
          if (stopReason !== undefined) return end(stopReason);
          if ((await whether(entry)) !== 'yes') return end('lost');
          publish('rejoining', { joinerId: entry.id, reason: 'lost' });
          await store('joining', { joinerId: entry.id, reason: 'lost' });
          const now = await entry.current?.().catch(() => undefined);
          if (now !== undefined) entry.joiner = now;
          // It held this call a moment ago: going back takes nothing that a caller had.
          const result = await joinOnce(entry, target, waitMs, true);
          if (result.state === 'joined') {
            // Only a line that dropped opens in full again. It never was a broken way when it came back to hear.
            if (since === undefined) {
              behaviour.opensAnew();
              deps.onWay?.({ joinerId: entry.id, came: 'joined' });
            }
            return { entry, media: result.media };
          }
          // As on the first way in: only a join that was stopped part way has anything to leave, unless another way is
          // next, which starts only when this one is out for certain.
          if (result.state === 'stopped') {
            const why = stopReason === undefined ? 'lost' : result.reason;
            const out = await isOut(entry, why);
            if (stopReason !== undefined || !out) return end(why);
            break;
          }
          deps.onWay?.({ joinerId: entry.id, came: result.reason });
          if (isPersonsNo(result.reason)) return end('not_admitted');
          const again =
            since === undefined &&
            result.state === 'failed' &&
            FALLBACK_FAILURES.includes(result.reason) &&
            stillRuns() &&
            stopReason === undefined;
          if (again) continue;
          if (more() && !(await isOut(entry, 'lost'))) return end('lost');
          break;
        }
        if (stopReason !== undefined) return end(stopReason);
        return more() && stillRuns() ? nextWay(target, true) : end('lost');
      }

      /** Waits, and no longer than until somebody stops the run. */
      function pause(ms: number): Promise<void> {
        if (ms === 0 || stopper.signal.aborted) return Promise.resolve();
        return new Promise((resolve) => {
          const done = () => {
            deps.clock.clearTimeout(timer);
            stopper.signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = deps.clock.setTimeout(done, ms);
          stopper.signal.addEventListener('abort', done, { once: true });
        });
      }

      async function inMeeting(entry: OrderedJoiner, wayIn: MeetingMedia): Promise<StayResult> {
        const media = gate.around(wayIn);
        inside = media;
        const allowed = (name: Tool) => deps.allowed?.(name) ?? true;
        const hosting = async () => (await media.canEndForAll?.().catch(() => false)) ?? false;
        const canEndForAll = async () => allowed('end_for_all') && (await hosting());
        let operatorEnd = false;
        const available = async () => {
          const host = await hosting();
          return tools.filter((name) => {
            if (!allowed(name)) return false;
            switch (name) {
              case 'leave':
                return true;
              case 'end_for_all':
                return host;
              case 'remove_person':
                return host && !!media.removePerson;
              case 'remove_recorders':
                return host && !!media.removeRecorders;
              case 'send_chat':
                return media.kind === 'text' && !!media.sendChat;
              case 'take_message':
                return behaviour.stance() === 'host' || behaviour.stance() === 'screen';
              case 'forward':
                return (
                  behaviour.stance() === 'screen' && !!deps.offers?.(name) && (media.kind === 'text' || !!media.forward)
                );
              case 'book':
                return !!deps.offers?.(name);
              case 'take_note':
                return !!duplex;
              default:
                return false;
            }
          });
        };
        const { answersFor, receptionistName } = behaviour.names;
        const contact = meetingContact(deps.salt, request.source);
        const joinedAt = deps.clock.now();
        cameIn ??= joinedAt;
        const stayedFrom = cameIn;
        const uncounted = !entry.joiner.abilities.reports_participants && media.kind === 'runtime';

        let live: LiveConversation | undefined;
        /** The conversation that only takes a message, after a forward nobody took. It is never finished itself. */
        let fallback: LiveConversation | undefined;
        /** The operator was asked into the meeting: what came of it, for the conversation's record. */
        let asked: { targetId: string; reached: 'yes' | 'no'; messageAfter?: MessageAfterForward } | undefined;
        /** The operator is being fetched, or is there on this way in: the meeting waits for a person. */
        let fetching: 'waiting' | 'ringing' | undefined;
        /** Somebody in the meeting has said something; a joiner never passes on what a bridge says. */
        let welcoming = false;
        let heard = false;
        let quietSince = joinedAt;
        let aloneSince: number | undefined;
        /** Somebody came in or spoke: once they are gone it does not wait for others. */
        let hadCompany = false;
        /** The way in said that somebody else is or was here; what is only heard does not say who is left. */
        let company = false;
        /** How many others the way in counts now; undefined while it has not said. */
        let around: number | undefined;
        /** Why a conversation that ended by itself did. */
        let endedWith: LeaveReason = 'outcome';
        let leavingFor: LeaveReason | undefined;
        /** Sitting in as the operator's internal assistant (s18-sit-in): its lines, and whether it still listens. */
        // Handover drains the conversation loop immediately. Its single finish transaction
        // waits for the listening seat to leave, so the private events belong to this call.
        let handover:
          | {
              drained: ReturnType<typeof handoverSignal>;
              leave: ReturnType<typeof handoverSignal>;
              done: Promise<CallOutcome>;
              stop: () => void;
            }
          | undefined;
        let sitting: { name: string; stopped: boolean; lastLine: number } | undefined;
        let leaveWith: (reason: LeaveReason) => void = () => {};

        const noteLeaving = (reason: LeaveReason): void => {
          if (leavingFor !== undefined) return;
          leavingFor = reason;
          deps.onLeaving?.(meetingId, reason);
        };
        // From the first moment: the meeting can end while the conversation is being prepared.
        let over: MeetingEnd | undefined;
        /** It leaves to join again, and has not left yet. */
        let droppingFor: 'lost' | undefined;
        media.onState((signal) => {
          if (isMeetingEnd(signal)) {
            // It is on its way out to come back, or the line dropped: that the host took it out, or ended the
            // meeting, is the last word.
            if (over === undefined || over === 'lost') over = signal;
            if (droppingFor !== undefined && signal !== 'lost') {
              leavingFor = signal;
              deps.onLeaving?.(meetingId, signal);
            }
            // The line went after its goodbye: it has left, as it said, and does not go back in.
            const why = signal === 'lost' && behaviour.goesAway() ? ASKED_TO_LEAVE : signal;
            if (why === ASKED_TO_LEAVE) endedWith = why;
            if (live !== undefined) noteLeaving(why);
            leaveWith(why);
          } else if (signal === 'participant_left') {
            // The new roster follows. A departure must never trigger arrival behaviour.
            return;
          } else if (signal === 'alone') {
            aloneSince ??= deps.clock.now();
            behaviour.alone();
          } else {
            aloneSince = undefined;
            hadCompany = true;
            company = true;
            behaviour.participantJoined();
            // Anyone who joins re-locks a passphrase unlock (D94).
            (fallback ?? live)?.noteOutsideParty?.();
          }
        });

        media.onCamera?.((sending) => {
          if (result === undefined) publish(sending ? 'camera_restored' : 'camera_lost', { joinerId: entry.id });
        });
        media.onPeople?.((others) => {
          company ||= others > 0;
          behaviour.people(others);
          around = others;
        });
        const notesToTheEnd = () =>
          (deps.listened ?? deps.onlyNotes)?.() === true && company ? { notesToTheEnd: true } : {};
        /**
         * It hosts the meeting and no person has come yet (PANT-4933): a note-taker is no person, and the quiet of
         * an empty room is no reason to go. It waits until `meetings.guest_wait_minutes`, the booked end or its
         * longest stay, and the silence rule starts with the first person. A phone line that cannot count people
         * keeps its own rules.
         */
        const waitsForGuest = (): boolean => {
          if (guestCame || uncounted || behaviour.stance() !== 'host') return false;
          if (!(company || hadCompany || heard)) return true;
          guestCame = true;
          // Somebody who spoke already set it; somebody who only came in starts it now.
          if (!heard) quietSince = deps.clock.now();
          publish('guest_arrived', { joinerId: entry.id });
          return false;
        };
        const guestWaitUntil = (): number | undefined => {
          const minutes = deps.guestWaitMinutes?.() ?? null;
          return minutes === null ? undefined : stayedFrom + minutes * MINUTE_MS;
        };
        /** Still waiting for the guest: the owner is told once after `meetings.guest_alert_minutes`. */
        const lookGuest = (): void => {
          if (noGuestTold) return;
          const minutes = deps.guestAlertMinutes?.() ?? 0;
          if (minutes <= 0 || deps.clock.now() < stayedFrom + minutes * MINUTE_MS) return;
          noGuestTold = true;
          const until = guestWaitUntil() ?? request.scheduledEnd;
          deps.onNoGuest?.({ since: stayedFrom, ...(until === undefined ? {} : { waitsUntil: until }) });
          publish('waiting_for_guest', { joinerId: entry.id, reason: 'no_show' });
        };

        // The text session keeps the opening and the welcome as it says them (PANT-4927); a runtime keeps its own.
        const begin = async (
          mode: 'screen' | 'message_only',
          saysOpening = media.kind === 'text',
        ): Promise<LiveConversation> => {
          const begun = await host.begin({ channelSessionRef: meetingId, contact, mode, saysOpening });
          // Takeover follows the conversation session, including a new one after a failed forward.
          if (media.pauseRoomSound) {
            const pause = media.pauseRoomSound;
            unsubscribeRoom?.();
            unsubscribeRoom = deps.events.subscribe({ scopeId: deps.scopeId, sessionId: begun.sessionId }, (event) => {
              if (event.type !== 'takeover.state') return;
              if (event.data.action === 'take') pause(true);
              if (event.data.action === 'release') pause(false);
            });
          }
          return {
            ...begun,
            // An interview opens with its own first question, after the announcement (S16-09).
            // Worked out when it is said: how it is in the meeting may have been changed by then (PANT-4301).
            get openingLine() {
              return behaviour.interview === true ? begun.openingLine : behaviour.openingLine(mode);
            },
            noteActivity() {
              quietSince = deps.clock.now();
              begun.noteActivity?.();
            },
            async *handler(turn, signal) {
              heard = true;
              quietSince = deps.clock.now();
              lastHeard = quietSince;
              for await (const event of begun.handler(turn, signal)) {
                if (event.type === 'end' && (event.reason === ASKED_TO_LEAVE || event.reason === ASKED_TO_END)) {
                  // Before the conversation's record is written, which says why it left.
                  const why = event.reason === ASKED_TO_END ? 'asked_to_end' : 'asked_to_leave';
                  endedWith = why;
                  noteLeaving(endedWith);
                  if (media.kind === 'runtime') queueMicrotask(() => leaveWith(why));
                }
                yield event;
              }
            },
          };
        };
        const sessionNow = (): string => (fallback ?? live)?.sessionId ?? '';
        const said = (line: string): void => deps.onSaid?.(sessionNow(), line);
        const greeted = (line: string): void => deps.onOpening?.(sessionNow(), line);

        const endHow = (reason: LeaveReason): EndHow => {
          const how = endHowFor(reason);
          // Nobody spoke: a limit that ended the conversation leaves no message from a machine.
          if (!heard && how.by !== 'operator_ended' && live?.outcome() !== undefined) {
            return { by: 'engine', nobodySpoke: true };
          }
          if (asked === undefined || (how.by === 'operator_ended' && asked.reached === 'no')) return how;
          const { targetId, reached, messageAfter } = asked;
          return {
            by: 'forward_result',
            result: { targetId, mode: 'cold', reached },
            ...(messageAfter === undefined ? {} : { messageAfter }),
          };
        };
        /** Writes the meeting's one record. */
        const finish = (first: LiveConversation): Promise<CallOutcome> => {
          noteLeaving(endedWith);
          const reason = leavingFor ?? endedWith;
          if (fallback !== undefined && asked !== undefined) {
            const action = fallback.outcome()?.action;
            if (action?.type === 'take_message') asked.messageAfter = action.message;
            fallback.discard?.(endHowFor(reason));
          }
          return first.finish(endHow(reason));
        };
        /** The receptionist is moving to another room: the record of this room's conversation. */
        const finishRoom = (conversation: LiveConversation): Promise<CallOutcome> => {
          if (fallback !== undefined && asked !== undefined) {
            const action = fallback.outcome()?.action;
            if (action?.type === 'take_message') asked.messageAfter = action.message;
            fallback.discard?.(endHowFor('outcome'));
          }
          return conversation.finish(endHow('outcome'));
        };
        /** Between rooms: the conversation of the room it left is over, the next one has not begun. */
        let changing = false;
        /** Whether the way in can hear the meeting (PANT-2804); a text way in that reports it. */
        const hearing = createHearingMonitor({
          now: () => deps.clock.now(),
          ...(deps.hearingLostSeconds === undefined ? {} : { lostAfterMs: deps.hearingLostSeconds * 1000 }),
        });

        const startAsking = (targetId: string): void => {
          asked = { targetId, reached: 'no' };
          if (live !== undefined) deps.forwards?.attempted(live.sessionId, targetId, 'model');
        };
        const askedCame = (reached: 'yes' | 'no'): void => {
          if (asked === undefined) return;
          asked.reached = reached;
          if (live !== undefined) deps.forwards?.result(live.sessionId, asked.targetId, reached);
        };
        /** Nobody came: the conversation that takes a message in their place. */
        const takeMessage = async (): Promise<LiveConversation | undefined> => {
          fetching = undefined;
          quietSince = deps.clock.now();
          if (leavingFor !== undefined) return undefined;
          askedCame('no');
          const next = await begin('message_only');
          if (leavingFor !== undefined) {
            next.discard?.();
            return undefined;
          }
          fallback = next;
          return next;
        };

        let stopWaiting: () => void = () => {};
        /** One room's conversation over the text way in. */
        // Sound came in and the recogniser found no word in it. Music, a cough or typing does that too: it is shown to
        // the owner, and only the captions being gone or somebody shown speaking makes it deaf (PANT-4301).
        let degraded = false;
        /** Since when no word came although several people are there; undefined where the way in cannot tell. */
        let wordless: number | undefined;
        const restored = () => {
          wordless = undefined;
          deaf.heard();
          if (!degraded) return;
          degraded = false;
          // With a speech model the looks count only while it is in doubt: what they said before is over.
          if (duplex) hearing.reset();
          hears();
        };
        const hearsNot = (since: number, extra: Pick<MeetingLogEntry, 'reason' | 'audio'>): void => {
          publish('hearing_lost', { joinerId: entry.id, ...extra });
          deaf.lost(since);
          deps.onUnheard?.({ since });
        };
        const hears = (): void => {
          publish('hearing_restored', { joinerId: entry.id });
          const since = deaf.since();
          deaf.restored();
          if (since !== undefined) deps.onUnheard?.({ since, until: deps.clock.now() });
        };
        // A new stay hears until the way in says otherwise.
        deaf.cameIn();
        let duplex: TextSessionDeps['duplex'];
        /** The same, also while it only listens. */
        let speechToSpeech: TextSessionDeps['duplex'];
        // Back in the meeting it left to hear again, it does not greet anybody anew (PANT-4301).
        const greets = (text: GatedTextMedia): boolean =>
          !!text.guests && deps.waitForPeople !== false && !behaviour.cameBack();
        const welcomeFor = (text: GatedTextMedia, conversation: LiveConversation): Welcome | undefined => {
          if (!text.guests || !greets(text)) return undefined;
          welcoming = true;
          return {
            guests: text.guests,
            name: receptionistName,
            asks: () => !behaviour.listens() && !behaviour.holdsBack(),
            expected: deps.expectedGuests ?? 0,
            lines: behaviour.welcomeLines,
            greeted() {
              quietSince = deps.clock.now();
              conversation.noteActivity?.();
            },
            started() {
              welcoming = false;
              quietSince = deps.clock.now();
              behaviour.joined({ reportsParticipants: entry.joiner.abilities.reports_participants });
            },
          };
        };
        const openText = (text: GatedTextMedia, conversation: LiveConversation): TextSession => {
          const welcome = welcomeFor(text, conversation);
          const opening = startTextSession({
            ...(welcome ? { welcome } : {}),
            media: text,
            duplex: speechToSpeech,
            onEvent: (event) => deps.onRuntimeEvent?.(conversation.sessionId, event),
            held: () => deps.holds?.(conversation.sessionId) ?? false,
            heard: () => {
              restored();
              heard = true;
              quietSince = deps.clock.now();
            },
            mayInterrupt: behaviour.mayInterrupt,
            hearCommand: behaviour.hearCommand,
            onlyListens: () => behaviour.listens() || deps.onlyNotes?.() === true,
            onListens: behaviour.onListens,
            answerRight: behaviour.answerRight,
            returns: behaviour.cameBack() && !behaviour.owesSound(),
            // The captions are all it hears with from here on, or until it was only quiet and may speak again.
            onUnlinked: () => {
              duplex = undefined;
            },
            speaksAgain: behaviour.speaksAgain,
            wordsFirst: behaviour.wordsFirst,
            missed: behaviour.missed,
            onRelink: () => {
              duplex = speechToSpeech;
              behaviour.catchUp();
            },
            onAudio: (audio) => {
              if (audio.fallback === 'no_utterance') {
                if (!degraded && deaf.since() === undefined)
                  publish('hearing_lost', { joinerId: entry.id, reason: 'speech_not_captioned', audio });
                degraded = true;
              } else publish(currentState, { joinerId: entry.id, audio });
            },
            conversation,
            contact,
            timers: deps.clock,
            finish: async () => {
              if (handover) {
                handover.drained.resolve();
                await handover.leave.promise;
              }
              return changing ? finishRoom(conversation) : finish(conversation);
            },
            onSpeech: deps.onSpeech,
            onSaid: said,
            onOpening: greeted,
            forward: {
              // This way in cannot ring anybody: the operator is told, and joins by themselves or not.
              async ask(targetId) {
                startAsking(targetId);
                fetching = 'waiting';
                publish('operator_asked', { joinerId: entry.id });
                if (!behaviour.listens()) {
                  const line = meetingOperatorAskedLine(answersFor);
                  await session?.say(line, { whole: true }).then(
                    () => said(line),
                    () => {},
                  );
                }
                const wait = new AbortController();
                const timer = deps.clock.setTimeout(() => wait.abort(), operatorWaitMs);
                stopWaiting = () => deps.clock.clearTimeout(timer);
                return wait.signal;
              },
              message: takeMessage,
            },
          });
          void opening.announced.then(() => {
            opened = true;
          });
          return opening;
        };
        // A runtime that welcomes the room on the page first says other words than its opening.
        const page = media.kind === 'runtime' ? media.welcomeMedia?.() : undefined;
        try {
          if (stopper.signal.aborted) throw new Error('stopped before the conversation began');
          if (media.kind === 'text' && media.pcm) {
            speechToSpeech = await deps.duplex?.();
            duplex = speechToSpeech;
          }
          const first = await begin('screen', media.kind === 'text' || (page !== undefined && greets(page)));
          live = first;
          if (media.kind === 'text') session = openText(media, first);
          behaviour.joined({
            reportsParticipants: entry.joiner.abilities.reports_participants,
            canEndForAll,
            realtimeAllowed: (name) => {
              switch (name) {
                case 'forward':
                  return allowed('forward') && behaviour.stance() === 'screen' && !!deps.offers?.('forward');
                case 'take_message':
                  return allowed('take_message') && (behaviour.stance() === 'host' || behaviour.stance() === 'screen');
                case 'note_answer':
                  return allowed('take_note');
                case 'select':
                  return allowed('book') && !!deps.offers?.('book');
                case 'send_link':
                case 'booking_reschedule':
                  return false;
                default:
                  return true;
              }
            },
            available,
          });
        } catch {
          // `begin` refused (or a leave came first): leave without a word.
          const reason = stoppedJoin();
          await media.close().catch(() => {});
          await entry.joiner.leave(meetingId, reason).catch(() => {});
          if (stopReason === undefined) {
            publish('failed', { joinerId: entry.id, reason: 'cancelled' });
            await store('failed', { joinerId: entry.id, reason: 'cancelled' });
            return { state: 'failed', reason: 'cancelled', joinerId: entry.id };
          }
          publish('left', { joinerId: entry.id, reason });
          await store('ended', { joinerId: entry.id, reason });
          return { state: 'ended', reason, joinerId: entry.id };
        }

        const first = live;
        const presence = deps.presence;
        const people = peoplePublisher(deps, meetingId);
        let lastRoster: { names: readonly string[]; complete: boolean; recorders: number } | undefined;
        deps.operatorSign?.onTap(() => {
          if (lastRoster !== undefined) people?.(lastRoster.names, lastRoster.complete, lastRoster.recorders);
        });
        media.onCaptions?.(behaviour.captions);
        if (media.onRoster)
          media.onRoster((names, complete, recorders) => {
            behaviour.roster(names, complete);
            presence?.roster(names, complete);
            lastRoster = { names, complete, recorders: recorders ?? 0 };
            people?.(names, complete, recorders ?? 0);
          });
        if (presence) {
          if (!media.onRoster) presence.roster(undefined);
          if (media.kind === 'text')
            media.onUtterance((line) => {
              if (!welcoming && !changing && line.kind !== 'chat') presence.answer(line.text);
            });
          else {
            unsubscribeAnswer?.();
            unsubscribeAnswer = deps.events.subscribe(
              { scopeId: deps.scopeId, sessionId: first.sessionId },
              (event) => {
                if (event.type === 'turn.heard' && event.untrusted?.text) presence.answer(event.untrusted.text.text);
              },
            );
          }
        }
        publish('in_meeting', { joinerId: entry.id });
        await store('in_meeting', { joinerId: entry.id });
        if (waitsForGuest()) publish('waiting_for_guest', { joinerId: entry.id });

        let rules: unknown;
        let result: Promise<StayResult> | undefined;
        let settle: (p: Promise<StayResult>) => void = () => {};
        const endWelcome = new AbortController();
        const left = new Promise<StayResult>((resolve) => {
          settle = resolve;
        });
        /** `lastLine` is said in place of the usual leaving line; `back`, it leaves to join again. */
        const leave = (wanted: LeaveReason, lastLine?: string, back = false): Promise<StayResult> => {
          if (result !== undefined) return result;
          tool = undefined;
          noteLeaving(wanted);
          // Sitting in, the conversation was handed over: the meeting ends for its own reason.
          const reason = sitting === undefined ? (leavingFor ?? wanted) : wanted;
          // The joiner reported the connection dropped, nothing else was ending it and a rejoin is left: it goes back
          // in (PANT-2764), by phone while the meeting still runs. A removal is the host's decision and never is.
          const drop =
            reason === 'lost' &&
            (back ||
              (over === 'lost' &&
                ((rejoined < mostRejoins(entry) && (!uncounted || stillRuns())) || (more() && stillRuns())))) &&
            rejoinMs > 0 &&
            stopReason === undefined &&
            sitting === undefined;
          if (drop) droppingFor = 'lost';
          result = (async (): Promise<StayResult> => {
            endWelcome.abort();
            deps.clock.clearInterval(rules);
            stopWaiting();
            if (fetching !== undefined && asked?.reached === 'no') {
              askedCame(reason === 'handed_over' && fetching === 'waiting' ? 'yes' : 'no');
            }
            // The last words of a conversation that ended by itself were part of it.
            const silent = isMeetingEnd(reason) || reason === endedWith || asked?.reached === 'yes';
            const line =
              welcoming ||
              sitting !== undefined ||
              behaviour.listens() ||
              takenOver() ||
              (deaf.since() !== undefined && !behaviour.runs()) ||
              (silent && fetching !== 'waiting')
                ? lastLine
                : meetingLeavingLine(receptionistName);
            if (session !== undefined) {
              await session.end(endHow(reason), isMeetingEnd(reason) ? lastLine : line).catch(() => undefined);
            } else {
              if (line !== undefined && media.kind === 'runtime' && media.speak !== undefined) {
                await media.speak(line, { last: true }).then(
                  () => said(line),
                  () => {}, // Nobody can hear it: the operator's phone is ringing, or the line went.
                );
              }
              if (handover) {
                handover.stop();
                handover.leave.resolve();
                await handover.done.catch(() => undefined);
              } else await finish(first).catch(() => undefined);
            }
            if (reason === 'asked_to_end' && media.endRoom) {
              roomResult = await media
                .endRoom(operatorEnd || allowed('remove_recorders'))
                .catch(() => 'not_confirmed' as const);
            } else if (
              reason !== 'asked_to_end' &&
              !drop &&
              !takenOver() &&
              sitting === undefined &&
              media.removeRecorders &&
              allowed('remove_recorders') &&
              (await hosting())
            ) {
              await media.removeRecorders(true).catch(() => {});
            }
            // Taken out, or the meeting over, while it said that it comes back: it does not.
            droppingFor = undefined;
            // So is the goodbye it was asked for while it was leaving to come back.
            const taken: LeaveReason | undefined = !drop
              ? undefined
              : over !== undefined && over !== 'lost'
                ? over
                : behaviour.goesAway()
                  ? ASKED_TO_LEAVE
                  : undefined;
            if (taken === ASKED_TO_LEAVE) deps.onLeaving?.(meetingId, taken);
            // Not known to be out, it is the only way that may go back in: two at once is worse.
            if (!(await isOut(entry, taken ?? reason))) ways.length = 0;
            await media.close().catch(() => {});
            if (taken !== undefined) {
              publish('left', { joinerId: entry.id, reason: taken });
              await store('ended', { joinerId: entry.id, reason: taken });
              return { state: 'ended', reason: taken, joinerId: entry.id };
            }
            if (drop) {
              leaveNow = undefined;
              session = undefined;
              inside = undefined;
              return { state: 'dropped', joinerId: entry.id };
            }
            publish('left', { joinerId: entry.id, reason });
            await store('ended', { joinerId: entry.id, reason });
            return { state: 'ended', reason, joinerId: entry.id };
          })();
          settle(result);
          return result;
        };
        const report = moderator(
          async () => allowed('remove_person') && (await hosting()),
          async (line) => {
            if (!media.speak) throw new Error('No speech');
            await media.speak(line);
            said(line);
          },
          async (person) => {
            if (!media.removePerson) throw new Error('Unavailable');
            await media.removePerson(person);
          },
          () => {},
        ); // The live service audits the reason and result together.
        tool = async ({ action, person }) => {
          if (!(await hosting()) || result || changing) return 'unavailable';
          if (action === 'end_for_all') {
            operatorEnd = true;
            await leave('asked_to_end');
            return 'ended';
          }
          if (action === 'remove_recorders' && media.removeRecorders) {
            await media.removeRecorders();
            return 'cleared';
          }
          if (!person || !media.removePerson) return 'unavailable';
          // Sitting in it says nothing: a warning to somebody is a spoken line.
          if ((sitting !== undefined || behaviour.listens()) && (action === 'disruption' || action === 'overstay'))
            return 'unavailable';
          if (action === 'remove_person') {
            await media.removePerson(person);
            return 'removed';
          }
          return action === 'disruption' || action === 'overstay'
            ? report(person, action).catch((error: unknown): ToolResult => {
                // Told to only listen just before the warning.
                if (error instanceof LineRefused) return 'unavailable';
                throw error;
              })
            : 'unavailable';
        };
        leaveNow = leave;
        leaveWith = (reason) => void leave(reason);

        sitInNow = async (sit) => {
          // After its goodbye it does not sit down again as somebody else.
          if (media.kind !== 'text' || !session || result !== undefined || leavingFor !== undefined || changing)
            return false;
          if (behaviour.goesAway()) return false;
          const lines = companionLines(sit, deps.soundKept?.(meetingId) ?? false);
          // Its three fixed lines are what everybody there has to know: that it listens, and that it is no person.
          const quiet = quietMedia({ ...media, speak: (line, at) => media.speak(line, at, 'required') }, lines);
          const say = (line: string): void => {
            if (sitting === undefined || result !== undefined) return;
            sitting.lastLine = deps.clock.now();
            void quiet.speak(line).then(
              () => said(line),
              () => {},
            );
          };
          // The conversation is over, handed over to the operator, and nothing is said as it ends.
          noteLeaving('handed_over');
          sitting = { name: sit.name, stopped: false, lastLine: deps.clock.now() };
          deps.clock.clearInterval(rules);
          endWelcome.abort();
          stopWaiting();
          welcoming = false;
          const ended = session;
          session = undefined;
          handover = {
            drained: handoverSignal(),
            leave: handoverSignal(),
            done: ended.done,
            stop: () => {
              sit.inside?.stop();
              sit.room?.stop();
            },
          };
          await Promise.race([handover.drained.promise, ended.end(endHow('handed_over')).catch(() => undefined)]);
          if (result !== undefined) return false;
          // It still leaves by the fixed rules: the meeting's end, its time, or being left alone. Silence is not one:
          // the operator is there.
          rules = deps.clock.setInterval(() => {
            if (result !== undefined) return;
            lookDeaf();
            const rule = leaveRule(
              {
                joinedAt: stayedFrom,
                maxMinutes: deps.maxMinutes?.() ?? DEFAULT_MAX_MINUTES,
                ...(request.scheduledEnd === undefined ? {} : { scheduledEnd: request.scheduledEnd }),
                ...(aloneSince === undefined ? {} : { aloneSince, hadCompany: true }),
                ...notesToTheEnd(),
              },
              deps.clock.now(),
            );
            if (rule !== undefined) void leave(rule);
          }, RULES_TICK_MS);
          const stopListening = (reason: 'stop_recording' | 'asked_to_leave'): void => {
            if (sitting === undefined || sitting.stopped) return;
            sitting.stopped = true;
            sit.inside?.stop();
            sit.room?.stop();
            publish('listening_stopped', { joinerId: entry.id, reason });
          };
          media.onState((signal) => {
            if (signal !== 'participant_joined' || sitting === undefined || sitting.stopped) return;
            if (deps.clock.now() - sitting.lastLine < LATE_ARRIVAL_GAP_MS) return;
            say(lines.lateArrival);
          });
          media.onUtterance((line) => {
            if (sitting === undefined || result !== undefined) return;
            // A chat line is dropped before anything reads it. One that reads as a reply to the assistant is only
            // recorded: a guest cannot steer it (s18-operator-replies). Once stopped it hears nothing more.
            if (line.kind === 'chat') {
              if (looksLikeReply(line.text)) sit.chatReply?.();
              return;
            }
            if (sitting.stopped) return;
            const group = (media.guests?.() ?? 2) > 1;
            switch (companionAsk(line.text, sitting.name, group)) {
              case 'leave':
                stopListening('asked_to_leave');
                void leave('asked_to_leave');
                return;
              case 'stop':
                stopListening('stop_recording');
                deps.onStopAsked?.(meetingId, line.text);
                return;
              case 'person':
                say(lines.notPerson);
                return;
              default:
                // Spoken to by name or not, it answers nothing else; the inside step reads the line (s18-notice).
                sit.inside?.hear({ text: line.text });
                sit.room?.heard({ text: line.text, speaker: line.speaker });
                return;
            }
          });
          companionSayNow = async (line) => {
            if (sitting === undefined || result !== undefined) return false;
            sitting.lastLine = deps.clock.now();
            await media.speak(line, undefined, 'person');
            said(line);
            return true;
          };
          media.onHearing?.((sample) => {
            if (sitting === undefined || sitting.stopped || result !== undefined) return;
            sit.room?.speaking(sample.othersSpeaking);
          });
          companionRoomLineNow = async (text, via) => {
            if (sitting === undefined || sitting.stopped || result !== undefined) return false;
            if (via === 'chat') {
              if (media.sendChat === undefined) return false;
              await media.sendChat(text);
              return true;
            }
            sitting.lastLine = deps.clock.now();
            await media.speak(text, undefined, 'person');
            said(text);
            return true;
          };
          publish('sitting_in', { joinerId: entry.id });
          say(lines.announcement);
          return true;
        };

        if (over !== undefined) return leave(over);
        if (stopReason !== undefined) return leave(stopReason);

        /** It hears nobody, and the next step about that is due (deaf.ts): true when it leaves for it. */
        // Only a way in that reports what it hears ever gets here deaf. By phone, silence and a dead line are the same:
        // there `leaveRule` (uncounted) says when to go, and a line that is up is never dialled again for silence.
        const lookDeaf = (): boolean => {
          const since = deaf.since();
          if (welcoming || changing || fetching !== undefined) return false;
          // With nobody there nobody is missed.
          if (around === 0) {
            deaf.alone();
            return false;
          }
          if (since === undefined) {
            if (!wordlessTold && wordless !== undefined && deps.clock.now() - wordless >= NO_WORDS_MS) {
              wordlessTold = true;
              deps.onDeaf?.({ kind: 'no_words', since: wordless });
            }
            return false;
          }
          // While a person speaks through it, or it sits in, it stays where it is and says nothing.
          const free = sitting === undefined && session !== undefined && deps.holds?.(sessionNow()) !== true;
          const step = deaf.due({
            runs: free && behaviour.runs(),
            mayRejoin: free && rejoinMs > 0,
            soundKept: deps.soundKept?.(meetingId) === true,
            losing: hearing.losing(),
            captionsGone: deafFor === 'captions_off',
            sayAfterMs: behaviour.sayDeafAfterMs,
          });
          if (step === undefined) return false;
          if (step === 'tell' || step === 'give_up') {
            deps.onDeaf?.({ kind: step === 'tell' ? 'cannot_hear' : 'gave_up', since });
          }
          if (step === 'tell') return false;
          if (step === 'give_up') void leave('lost', meetingGaveUpLine(answersFor));
          else {
            deafSince = since;
            void leave('lost', step === 'say_and_rejoin' ? MEETING_AUDIO_REJOIN_LINE : undefined, true);
          }
          return true;
        };

        /** Once a second: whether it is time to leave, or to say again what it is. */
        const look = (): void => {
          // The operator's phone rings, or they are in the meeting on this way in: it lasts as long as they stay.
          if (leavingFor !== undefined || fetching === 'ringing') return;
          // They asked it to wait (PANT-3398): the quiet while they are away is not a reason to leave.
          if ((fallback ?? live)?.waitingUntil?.() !== undefined) quietSince = deps.clock.now();
          // People wait for a late operator: their quiet is not a reason to leave either (s19-step-in).
          if (deps.holdsQuiet?.() === true) quietSince = deps.clock.now();
          const waiting = waitsForGuest();
          if (waiting) lookGuest();
          const until = waiting ? guestWaitUntil() : undefined;
          const rule = leaveRule(
            {
              joinedAt: stayedFrom,
              ...(uncounted ? { uncounted } : {}),
              ...(waiting ? { waitsForGuest: true, ...(until === undefined ? {} : { guestWaitUntil: until }) } : {}),
              ...((rejoined > 0 || deps.cameBack === true) && !heard ? { unheardSince: joinedAt } : {}),
              maxMinutes: deps.maxMinutes?.() ?? DEFAULT_MAX_MINUTES,
              ...(request.scheduledEnd === undefined ? {} : { scheduledEnd: request.scheduledEnd }),
              ...(fetching === 'waiting' ? {} : { quietSince }),
              ...(aloneSince === undefined
                ? {}
                : { aloneSince, hadCompany: hadCompany || heard || notesToTheEnd().notesToTheEnd === true }),
              ...notesToTheEnd(),
            },
            deps.clock.now(),
          );
          if (rule !== undefined) {
            leaveWith(rule);
            return;
          }
          // It said that it ends the call now, or that it leaves, and nobody had anything else or said "wait". A
          // person who took over decides on ending the call instead; asked to leave, it leaves all the same.
          const ending = behaviour.dueToEnd(session?.speaking(), deps.holds?.(sessionNow()) === true);
          if (ending !== undefined) {
            endedWith = ending;
            leaveWith(ending);
            return;
          }
          // It said goodbye: no question, no notice and no way back in any more.
          if (behaviour.goesAway()) return;
          presence?.tick();
          if (lookDeaf()) return;
          // Between rooms nobody is listening to what it is.
          if (welcoming || changing || fetching !== undefined || deps.holds?.(sessionNow()) === true) return;
          if (media.kind === 'runtime' && media.speak === undefined) return;
          const notice = behaviour.dueAnnouncement();
          const line =
            notice ??
            // Deaf, it would not hear the answer.
            (session?.speaking() === true ||
            aloneSince !== undefined ||
            behaviour.listens() ||
            deaf.since() !== undefined
              ? undefined
              : presence?.question());
          if (line === undefined) {
            addSomething();
            return;
          }
          const right = notice === undefined ? undefined : 'required';
          const spoken =
            session?.say(line, { whole: true, right }) ??
            (media.kind === 'runtime' ? media.speak?.(line, { right }) : undefined);
          void spoken?.then(
            () => {
              said(line);
              // The opening may have broken off; what is kept has been said now.
              if (uncounted && notice !== undefined) deps.onAnnounced?.(meetingId);
            },
            () => {},
          );
        };
        /** In a real pause it may add one short thing by itself (PANT-4528); a voice that speaks by itself never does. */
        const addSomething = (): void => {
          const held = session;
          if (held === undefined || duplex !== undefined || held.speaking() || aloneSince !== undefined) return;
          if (deaf.since() !== undefined || !behaviour.holdsBack()) return;
          void behaviour
            .remark(stopper.signal)
            .then(async (remark) => {
              if (remark === undefined) return;
              let begun = false;
              const words = () => {
                begun = held === session && remark.stands();
                return begun ? remark.text : '';
              };
              await held.say(words, { right: remark.stands }).catch(() => {});
              const whole = begun && remark.stands();
              if (whole) said(remark.text);
              remark.over(whole);
            })
            .catch(() => {});
        };
        rules = deps.clock.setInterval(look, RULES_TICK_MS);

        /** Tells the operator's live page at once; what else is done about it is `lookDeaf`'s. */
        const hearingChanged = (change: HearingChange | undefined): void => {
          if (change === undefined || result !== undefined) return;
          if (change.kind === 'restored') hears();
          else {
            deafFor = change.cause;
            hearsNot(change.since, { reason: change.cause });
          }
        };

        /** The conversation ended by itself (its outcome, a limit, or a request to leave); not by a move. */
        const watch = (held: TextSession): void => {
          const ended = () => {
            if (held === session && !changing) void leave(endedWith);
          };
          void held.done.then(ended, ended);
        };

        /** One step between rooms, after the one before it. */
        const move = async (text: GatedTextMedia, signal: MeetingRoomSignal): Promise<void> => {
          if (result !== undefined || leavingFor !== undefined) return;
          if (signal.kind === 'failed') return void leave('room_failed');
          if (!changing) {
            changing = true;
            publish('changing_room', { joinerId: entry.id });
            stopWaiting();
            await session?.end(endHow('outcome')).catch(() => undefined);
          }
          if (signal.kind === 'moving' || result !== undefined || leavingFor !== undefined) return;
          // A new room: nobody there has been told who it is, asked for anything or heard yet.
          asked = undefined;
          fallback = undefined;
          fetching = undefined;
          heard = false;
          aloneSince = undefined;
          company = false;
          quietSince = deps.clock.now();
          hearing.reset();
          degraded = false;
          wordless = undefined;
          if (deaf.since() !== undefined) hears();
          opened = false;
          behaviour.opensAnew();
          const next = await begin('screen');
          if (result !== undefined || leavingFor !== undefined) {
            next.discard?.();
            return;
          }
          live = next;
          session = openText(text, next);
          changing = false;
          watch(session);
          publish('in_room', { joinerId: entry.id, room: signal.room });
        };

        if (session !== undefined) {
          watch(session);
          const onRoom = media.kind === 'text' ? media.onRoom : undefined;
          if (media.kind === 'text' && onRoom !== undefined) {
            const text = media;
            let moves = Promise.resolve();
            onRoom((signal) => {
              moves = moves.then(() => move(text, signal)).catch(() => void leave('room_failed'));
            });
          }
          if (media.kind === 'text') {
            const onHearing = media.onHearing;
            if (onHearing !== undefined) {
              // Words said aloud came through; a chat message proves nothing about hearing.
              media.onUtterance((line) => {
                if (!welcoming && line.kind !== 'chat') {
                  restored();
                  hearingChanged(hearing.heard());
                }
              });
              onHearing((sample) => {
                const speaking = sample.othersSpeaking || sample.othersCaptioned === true;
                // Somebody begins to speak while it adds something nobody asked for: not a word more of it.
                if (behaviour.sees(speaking) && media.kind === 'text') media.interrupt();
                // Counted only while several people are there and their words would show.
                if (welcoming || changing || (around ?? 0) < 2 || !sample.captionsOn) wordless = undefined;
                else wordless ??= deps.clock.now();
                if (welcoming || result !== undefined || changing) return;
                if (around === 0) {
                  if (!hearing.deaf()) hearing.reset();
                  return;
                }
                // Somebody is talking, or nothing would show it: a meeting it cannot hear is not a silent one.
                if (sample.othersSpeaking || !sample.captionsOn) quietSince = deps.clock.now();
                if (duplex && deps.onlyNotes?.() !== true && !behaviour.wordsFirst() && !degraded) return;
                if (sample.othersCaptioned) restored();
                hearingChanged(hearing.sample(sample));
              });
            }
            void session?.announced.then(() => {
              if (result === undefined && leavingFor === undefined) deps.onAnnounced?.(meetingId);
            });
            const onRoomAllow = media.onRoomAllow;
            if (onRoomAllow !== undefined) {
              // The room picture asks (s20-guest-allow): one fixed sentence after the opening line, said and
              // posted; an allow is confirmed in the chat, and aloud when it was said.
              const text = media;
              const post = (line: string) => void text.sendChat?.(line).catch(() => {});
              const speak = (line: string) =>
                session?.say(line, { whole: true }).then(
                  () => said(line),
                  () => {},
                );
              void session?.announced.then(() => {
                if (result !== undefined || leavingFor !== undefined || behaviour.listens() || behaviour.cameBack())
                  return;
                const line = roomPictureAskLine(answersFor);
                post(line);
                return speak(line);
              });
              onRoomAllow((change) => {
                deps.onRoomAllow?.(sessionNow(), change);
                if (
                  change.kind !== 'allowed' ||
                  result !== undefined ||
                  leavingFor !== undefined ||
                  behaviour.listens()
                )
                  return;
                const line = roomPictureAllowedLine(change.name, answersFor);
                post(line);
                if (change.by === 'voice') void speak(line);
              });
            }
            deps.onText?.(meetingId, {
              ...media,
              onUtterance: (cb) =>
                media.onUtterance((line) => {
                  if (!welcoming) cb(line);
                }),
            });
          }
        } else if (media.kind === 'runtime') {
          const ringOperator = async (targetId: string): Promise<void> => {
            startAsking(targetId);
            fetching = 'ringing';
            const came = await media.forward?.(targetId);
            if (result !== undefined) return;
            if (came?.reached === 'yes') {
              askedCame('yes');
              // The operator is in the meeting on this way in: it ends when they leave, and not before.
              await came.over;
              void leave('handed_over');
              return;
            }
            const second = await takeMessage();
            if (second === undefined) return;
            second.signal.addEventListener('abort', () => void leave(endedWith), { once: true });
            await media.attach(second, contact);
          };
          first.signal.addEventListener(
            'abort',
            () => {
              const action = first.outcome()?.action;
              if (result === undefined && action?.type === 'forward' && media.forward !== undefined) {
                ringOperator(action.targetId).catch(() => leave('lost'));
              } else void leave(endedWith);
            },
            { once: true },
          );
          try {
            // LiveKit can already hear the browser when attached. Use the
            // page for disclosure first, then attach without a second opening.
            const welcome = page && welcomeFor(page, first);
            if (page && welcome) {
              const signal = AbortSignal.any([first.signal, endWelcome.signal, stopper.signal]);
              const ready = await welcomeRoom(
                welcome,
                deps.clock,
                signal,
                page,
                first,
                contact,
                async (line, right) => {
                  await page.speak(line, undefined, right);
                  greeted(line);
                },
              );
              if (!ready) return leave(endedWith);
              opened = true;
              deps.onAnnounced?.(meetingId);
              await media.attach({ ...first, openingLine: '' }, contact);
            } else await media.attach(first, contact);
            void media.announced?.().then((whole) => {
              if (whole) opened = true;
              if (whole && result === undefined && leavingFor === undefined) deps.onAnnounced?.(meetingId);
            });
          } catch {
            return leave('lost');
          }
        }
        // `leave` is always reached: by the session's end, the runtime's end, the joiner or a stop.
        return left;
      }

      const done = run().finally(() => {
        unsubscribeRoom?.();
        unsubscribeAnswer?.();
        ungate();
      });
      done.catch(() => {});
      const leaveFor = (reason: MeetingStop): Promise<MeetingRunResult> => {
        leaving ??= (async () => {
          stopReason ??= reason;
          stopper.abort();
          if (leaveNow !== undefined) {
            const stay = await leaveNow(reason);
            // Caught while it was leaving a dropped connection: the run sees the stop and joins nothing.
            if (stay.state !== 'dropped') return stay;
          }
          return done;
        })();
        return leaving;
      };

      return {
        meetingId,
        textSession: () => session,
        speaks: () => inside?.kind === 'text' || inside?.speak !== undefined,
        output: {
          async speak(sessionId, text) {
            if (session !== undefined) return session.output.speak(sessionId, text);
            if (inside?.kind !== 'runtime' || inside.speak === undefined) throw new Error('nothing can be said here');
            await inside.speak(text, { right: 'person' });
          },
          async terminate() {
            await leaveFor('operator');
          },
        },
        done,
        tool: (input) => tool?.(input) ?? Promise.resolve('unavailable'),
        sitIn: (sit) => (leaving === undefined ? (sitInNow?.(sit) ?? Promise.resolve(false)) : Promise.resolve(false)),
        companionSay: (line) =>
          leaving === undefined ? (companionSayNow?.(line) ?? Promise.resolve(false)) : Promise.resolve(false),
        companionRoomLine: (text, via) =>
          leaving === undefined
            ? (companionRoomLineNow?.(text, via) ?? Promise.resolve(false))
            : Promise.resolve(false),
        leave: leaveFor,
      };
    },
  };
}

function handoverSignal() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
