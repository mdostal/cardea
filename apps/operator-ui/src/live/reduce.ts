// The live panel as a pure reduction of the event stream: every event, in `seq` order, folds into one
// view model per conversation session. Replaying a recorded call is a complete test of the panel and
// a reconnect is a replay. Event types this file does not know are ignored, so later stories can add
// events without touching it.
//
// Trust rule: `data` holds ids, enums and counters only, and everything shown from it is a fixed
// phrase keyed by a known code (`text.ts`). Free text stays an `UntrustedText` value and reaches the
// screen only through `UntrustedText` (party text) or as a plain React text node (receptionist and
// operator lines). No forward target number exists in an event; a target is shown by its label.
import type { StreamEvent } from '../api/events';
import type { UntrustedText } from '../api/operations';
import { isNumberCheck, type NumberCheck } from './number-check';

/** The event types this reducer reads. Every one is a server event type (`test/live/contract.test.ts`). */
export const HANDLED_TYPES = [
  'session.started',
  'character.state',
  'media.available',
  'room.allowed',
  'room.stopped',
  'turn.heard',
  'reply.spoken',
  'action.decided',
  'guard.verdict',
  'forward.attempted',
  'forward.result',
  'message.taken',
  'recording.state',
  'takeover.state',
  'takeover.time_left',
  'handover.state',
  'session.ended',
  'translation.ready',
  'memory.skipped',
  'elevation.state',
  'thought.changed',
  'channel.note',
] as const;

export type HandledType = (typeof HANDLED_TYPES)[number];

export interface SpokenLine {
  kind: 'party' | 'receptionist' | 'operator';
  seq: number;
  at: string;
  text: UntrustedText;
  /** False after a recording stop: shown live, not stored with the call. */
  stored: boolean;
  /** The operator's-language translation of this line, when translation is on (ui-translation). */
  translation?: LineTranslation;
  /** The opening line (turn 0): published when it is prepared, which in a meeting can be long before it is said. */
  opening?: true;
}

/** A translation shown under its line. `language` is a checked language code; `text` stays untrusted. */
export interface LineTranslation {
  language: string;
  text: UntrustedText;
}

/** The runtime id of a conversation in a meeting (`apps/receptionist/src/core/meetings-live.ts`). */
const MEETING_RUNTIME = 'meeting';

/** The same pattern the server's language codes pass (`LANGUAGE_CODE`). */
const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;

export type EventLineKind =
  'decision' | 'verdict' | 'forward' | 'forward_result' | 'recording' | 'takeover' | 'memory' | 'elevation' | 'thought';

/** An inline event line. `code` and `detail` are trusted enums; `text.ts` turns them into words. */
export interface EventLine {
  kind: 'event';
  event: EventLineKind;
  seq: number;
  at: string;
  /** The main code (an action, a verdict, a reached value, a recording state, a takeover action). */
  code: string;
  /** A reason code, when there is one. */
  reason?: string;
  /** A forward target id (a label, never a number). */
  targetId?: string;
  /** Forward mode, takeover mode, or `operator` when the operator did it. */
  by?: string;
  /** The background work is notes made before anybody asked (PANT-3537), not a question handed over. */
  preparing?: boolean;
  /** A background thought's question and answer (PANT-2904): untrusted, shown only through `UntrustedText`. */
  question?: UntrustedText;
  answer?: UntrustedText;
}

export type Line = SpokenLine | EventLine;

export interface Decision {
  action: string;
  targetId?: string;
  reason?: string;
}

export interface Verdict {
  verdict: string;
  reason: string;
}

export interface Forward {
  targetId: string;
  mode: string;
  /** `attempting` until the result arrives. */
  state: 'attempting' | 'reached' | 'not_reached' | 'unknown' | 'failed';
}

export interface Outcome {
  outcome: 'forwarded' | 'message_taken' | 'ended' | (string & {});
  why?: string;
  targetId?: string;
  reached?: string;
  messageId?: string;
  durationMs?: number;
  turns?: number;
  /** Epoch milliseconds of `session.ended`, or null when its time is unreadable. */
  endedAt: number | null;
}

export interface SessionInfo {
  id: string;
  /** The `seq` that opened this session here (its `session.started`, or its first event when joined late). */
  firstSeq: number;
  /** Epoch milliseconds of `session.started`, or null when not seen or unreadable. */
  startedAt: number | null;
  caller?: UntrustedText;
  channel?: { id: string; kind: string };
  controls: readonly string[];
  /** `message_only` after a failed forward: the call can only take a message, so it is not put through again. */
  mode?: 'screen' | 'message_only';
  /** True when the conversation is held in a meeting (j3-meetings-ui). */
  meeting?: boolean;
  /** `terminal` when the operator vouched for the typed caller (`cardea talk --vouched`, PANT-3005). */
  vouchedBy?: 'terminal';
  /** What the phone network said of the caller's number; absent on a channel with no number (PANT-3622). */
  numberCheck?: NumberCheck;
  /** The name the number is listed under at the carrier (CNAM, PANT-3641): untrusted, never proof of who calls. */
  listedAs?: UntrustedText;
}

export interface SessionView {
  /** Its messages are only read and never answered (a mail in a mailbox Cardea watches): no live call. */
  observed: boolean;
  characterState?: string;
  /** Whether a live copy of the character's meeting camera can be fetched now; null until the stream says. */
  camera: boolean | null;
  /** Whether a meeting picture can be fetched now (s20-room-picture); null until the stream says. */
  room: boolean | null;
  /** Whether the character's voice can be heard now (s20-voice-listen); null until the stream says. */
  voice: boolean | null;
  /**
   * Who in the meeting allowed their video, by the name Meet shows (outside text), and how many have
   * not, from `room.allowed` and `room.stopped` (s20-guest-allow); null until either is seen.
   */
  roomPeople: { allowed: UntrustedText[]; notAllowed: number } | null;
  session: SessionInfo;
  lines: Line[];
  decision: Decision | null;
  /** The latest monitor verdict; null until the monitor says anything. */
  verdict: Verdict | null;
  forward: Forward | null;
  recording: 'recording' | 'stopped' | null;
  /** Whether audio is recorded or a transcript only; null when the stream did not say. */
  recordingMode: 'audio' | 'transcript_only' | null;
  /** True after a stop the carrier has not confirmed: the audio may still be recorded. */
  recordingUnconfirmed: boolean;
  /** True after the last try at call end failed too: the carrier never confirmed the audio stopped. */
  recordingNeverConfirmed: boolean;
  /** Why the recording last changed: `caller_request`, `operator` or `carrier_failed`. */
  recordingReason: string | null;
  takeover: 'model' | 'operator';
  /** The id of the session that holds the conversation (a browser's `ui_...`), while an operator does. */
  holder: string | null;
  /** The operator ended the call or put it through; nothing steers it any more and its end is on the way. */
  leaving: 'end' | 'forward' | null;
  /** When the call-length limit ends the call, on the stream's clock, once the operator holding it was warned (PANT-3304). */
  lengthEndsAt: number | null;
  /** Where a live handover to a paired device stands (s12-push); null when none was asked for. */
  handover: 'waiting' | 'taken' | 'phone' | 'message_taken' | 'ended' | null;
  /** True while the call has unlocked internal knowledge levels (PANT-2677). */
  elevated: boolean;
  outcome: Outcome | null;
}

export interface LiveState {
  /** Every session the stream holds, oldest start first. */
  sessions: SessionView[];
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function time(at: string): number | null {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
}

function textOf(event: StreamEvent, key: string): UntrustedText | undefined {
  const value = event.untrusted?.[key];
  return value && typeof value.text === 'string' ? value : undefined;
}

function stored(event: StreamEvent): boolean {
  return event.stored !== false && event.data.stored !== false;
}

function channelOf(event: StreamEvent): SessionInfo['channel'] {
  if (event.channel) return event.channel;
  const channel = event.data.channel;
  if (typeof channel === 'object' && channel !== null) {
    const { id, kind } = channel as Record<string, unknown>;
    if (typeof id === 'string' && typeof kind === 'string') return { id, kind };
  }
  return undefined;
}

function emptyView(event: StreamEvent): SessionView {
  return {
    observed: false,
    session: { id: event.sessionId, firstSeq: event.seq, startedAt: null, controls: [] },
    camera: null,
    room: null,
    voice: null,
    roomPeople: null,
    lines: [],
    decision: null,
    verdict: null,
    forward: null,
    recording: null,
    recordingMode: null,
    recordingReason: null,
    recordingUnconfirmed: false,
    recordingNeverConfirmed: false,
    takeover: 'model',
    holder: null,
    leaving: null,
    lengthEndsAt: null,
    handover: null,
    elevated: false,
    outcome: null,
  };
}

/** Folds one event into its session's view. Mutates `view`; `reduceEvents` owns every view it folds. */
function apply(view: SessionView, event: StreamEvent) {
  const { data } = event;
  const base = { seq: event.seq, at: event.at };
  switch (event.type) {
    case 'character.state':
      if (typeof data.state === 'string') view.characterState = data.state;
      break;
    case 'media.available':
      // Only whether there is a picture: the picture itself is never in the stream.
      if (view.outcome !== null) break;
      if (typeof data.camera === 'boolean') view.camera = data.camera;
      if (typeof data.room === 'boolean') view.room = data.room;
      if (typeof data.voice === 'boolean') view.voice = data.voice;
      break;
    case 'room.allowed':
    case 'room.stopped': {
      // Who allowed is kept by the meeting page against Meet's participant id; this only words it.
      const name = textOf(event, 'name');
      const notAllowed = num(data.notAllowed);
      if (notAllowed === undefined) return;
      const people = view.roomPeople ?? { allowed: [], notAllowed };
      people.notAllowed = notAllowed;
      if (name) {
        const at = people.allowed.findIndex((one) => one.text === name.text);
        if (event.type === 'room.allowed' && at === -1) people.allowed.push(name);
        if (event.type === 'room.stopped' && at !== -1) people.allowed.splice(at, 1);
      }
      view.roomPeople = people;
      return;
    }
    case 'session.started': {
      view.session.startedAt = time(event.at);
      view.session.caller = textOf(event, 'caller');
      view.session.listedAs = textOf(event, 'listedAs');
      view.session.channel = channelOf(event) ?? view.session.channel;
      view.session.controls = Array.isArray(data.controls)
        ? data.controls.filter((c): c is string => typeof c === 'string')
        : [];
      if (data.runtimeId === MEETING_RUNTIME) view.session.meeting = true;
      if (data.mode === 'screen' || data.mode === 'message_only') view.session.mode = data.mode;
      if (view.session.controls.includes('stop_recording')) view.recording ??= 'recording';
      if (data.recording === 'audio' || data.recording === 'transcript_only') view.recordingMode ??= data.recording;
      if (data.vouchedBy === 'terminal') view.session.vouchedBy = 'terminal';
      if (isNumberCheck(data.numberCheck)) view.session.numberCheck = data.numberCheck;
      return;
    }
    case 'turn.heard': {
      // Observed again as soon as the note says so, which comes after it.
      view.observed = false;
      const text = textOf(event, 'text');
      if (text) view.lines.push({ ...base, kind: 'party', text, stored: stored(event) });
      return;
    }
    case 'reply.spoken': {
      const text = textOf(event, 'text');
      if (!text) return;
      const operator = data.by === 'operator' || text.source === 'operator';
      const opening = !operator && data.turn === 0 ? { opening: true as const } : {};
      view.lines.push({
        ...base,
        kind: operator ? 'operator' : 'receptionist',
        text,
        stored: stored(event),
        ...opening,
      });
      return;
    }
    case 'action.decided': {
      const action = str(data.action);
      if (!action) return;
      const cause = str(data.cause);
      const reason = str(data.endReason) ?? (cause && cause !== 'decision' ? cause : undefined);
      view.decision = { action, targetId: str(data.targetId), reason };
      view.lines.push({
        ...base,
        kind: 'event',
        event: 'decision',
        code: action,
        reason,
        targetId: str(data.targetId),
      });
      return;
    }
    case 'guard.verdict': {
      const verdict = str(data.verdict);
      const reason = str(data.reason);
      if (!verdict || !reason) return;
      view.verdict = { verdict, reason };
      if (verdict !== 'allow') view.lines.push({ ...base, kind: 'event', event: 'verdict', code: verdict, reason });
      return;
    }
    case 'forward.attempted': {
      const targetId = str(data.targetId);
      if (!targetId) return;
      const mode = str(data.mode) ?? 'cold';
      view.forward = { targetId, mode, state: 'attempting' };
      const by = data.by === 'operator' ? 'operator' : mode;
      view.lines.push({ ...base, kind: 'event', event: 'forward', code: 'attempted', targetId, by });
      return;
    }
    case 'forward.result': {
      const targetId = str(data.targetId) ?? view.forward?.targetId;
      if (!targetId) return;
      const reached = str(data.reached) ?? 'unknown';
      const state: Forward['state'] =
        data.failed === true ? 'failed' : reached === 'yes' ? 'reached' : reached === 'no' ? 'not_reached' : 'unknown';
      view.forward = { targetId, mode: str(data.mode) ?? view.forward?.mode ?? 'cold', state };
      view.lines.push({ ...base, kind: 'event', event: 'forward_result', code: state, targetId });
      return;
    }
    case 'message.taken': {
      // The decision line names its reason when the decision itself did not.
      const why = str(data.why);
      const decision = view.decision;
      if (why && decision && decision.action === 'take_message' && !decision.reason) {
        decision.reason = why;
        const line = view.lines.findLast(
          (l): l is EventLine => l.kind === 'event' && l.event === 'decision' && l.code === 'take_message',
        );
        if (line && !line.reason) line.reason = why;
      }
      return;
    }
    case 'recording.state': {
      const to = str(data.to);
      if (to !== 'stopped' && to !== 'recording' && to !== 'transcript_only') return;
      view.recording = to === 'stopped' ? 'stopped' : 'recording';
      if (to !== 'stopped') view.recordingMode = to === 'recording' ? 'audio' : 'transcript_only';
      const reason = str(data.reason);
      // A caller who asks after a stop does not confirm it.
      const repeated = data.from === 'stopped' && reason === 'caller_request';
      if (!repeated) {
        view.recordingUnconfirmed = reason === 'carrier_unconfirmed';
        view.recordingNeverConfirmed = reason === 'carrier_never_confirmed';
      }
      // Whether the carrier confirmed a stop says nothing about who asked for it.
      const carrier =
        reason === 'carrier_unconfirmed' || reason === 'carrier_confirmed' || reason === 'carrier_never_confirmed';
      if (!carrier) view.recordingReason = reason ?? null;
      view.lines.push({
        ...base,
        kind: 'event',
        event: 'recording',
        code: carrier ? reason : repeated ? 'caller_final' : to,
        reason,
      });
      return;
    }
    case 'takeover.state': {
      const mode = data.mode === 'operator' ? 'operator' : 'model';
      const action = str(data.action);
      const actor = str(data.operatorSessionId);
      view.takeover = mode;
      // A line from a second device changes nobody's hold; only a take does.
      if (mode === 'model') {
        view.holder = null;
        view.lengthEndsAt = null;
      } else if (action === 'take' || view.holder === null) view.holder = actor ?? null;
      if (action === 'end') view.leaving = 'end';
      if (action === 'forward_now') view.leaving = 'forward';
      if (action === 'take' || action === 'release') {
        const reason = action === 'release' && actor === 'system' ? 'idle' : undefined;
        view.lines.push({ ...base, kind: 'event', event: 'takeover', code: action, by: mode, reason });
      }
      return;
    }
    case 'takeover.time_left': {
      // Only the operator holding the call is warned; a warning that arrives after the hand-back says nothing.
      const left = num(data.msLeft);
      const at = time(event.at);
      if (view.takeover === 'operator' && left !== undefined && at !== null) view.lengthEndsAt = at + Math.max(0, left);
      return;
    }
    case 'handover.state': {
      const state = str(data.state);
      if (
        state === 'waiting' ||
        state === 'taken' ||
        state === 'phone' ||
        state === 'message_taken' ||
        state === 'ended'
      )
        view.handover = state;
      return;
    }
    case 'session.ended': {
      view.camera = false;
      view.room = false;
      view.voice = false;
      view.outcome = {
        outcome: str(data.outcome) ?? 'ended',
        why: str(data.why),
        targetId: str(data.targetId) ?? view.forward?.targetId,
        reached: str(data.reached),
        messageId: str(data.messageId),
        durationMs: num(data.durationMs),
        turns: num(data.turns),
        endedAt: time(event.at),
      };
      return;
    }
    case 'memory.skipped': {
      const reason = str(data.reason);
      if (reason) view.lines.push({ ...base, kind: 'event', event: 'memory', code: 'skipped', reason });
      return;
    }
    case 'thought.changed': {
      // The background brain (PANT-2904): "thinking…" when asked, then what it found or why it did not.
      const change = str(data.change);
      const thoughtId = str(data.thoughtId);
      if (!change || !thoughtId) return;
      const question = textOf(event, 'question');
      const answer = textOf(event, 'answer');
      const reason = change === 'answered' ? (data.found === true ? 'found' : 'not_found') : str(data.failure);
      view.lines.push({
        ...base,
        kind: 'event',
        event: 'thought',
        code: change,
        targetId: thoughtId,
        ...(reason ? { reason } : {}),
        ...(data.kind === 'prepare' ? { preparing: true } : {}),
        ...(change === 'asked' && question ? { question } : {}),
        ...(change === 'answered' && answer ? { answer } : {}),
      });
      return;
    }
    case 'elevation.state': {
      const state = str(data.state);
      const method = str(data.method);
      if (!state) return;
      if (state === 'elevated') view.elevated = true;
      else if (state === 'relocked' || state === 'locked_out') view.elevated = false;
      view.lines.push({ ...base, kind: 'event', event: 'elevation', code: state, reason: method });
      return;
    }
    case 'translation.ready': {
      // Attached to the line it translates; a translation of a line this panel does not hold is dropped.
      const text = textOf(event, 'text');
      const ofSeq = num(data.ofSeq);
      const language = str(data.language);
      if (!text || ofSeq === undefined || !language || !LANGUAGE.test(language)) return;
      const line = view.lines.find((l): l is SpokenLine => l.seq === ofSeq && l.kind !== 'event');
      if (line) line.translation = { language, text };
      return;
    }
    case 'channel.note':
      if (data.note === 'observed') view.observed = true;
      return;
    default:
      // Unknown types are ignored so later stories can add events.
      return;
  }
}

const HANDLED: ReadonlySet<string> = new Set(HANDLED_TYPES);

/** The whole panel from the events the stream holds (any order, duplicates allowed). */
export function reduceEvents(events: readonly StreamEvent[]): LiveState {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const views = new Map<string, SessionView>();
  let lastSeq = -1;
  for (const event of ordered) {
    if (event.seq === lastSeq) continue;
    lastSeq = event.seq;
    if (!event.sessionId || !HANDLED.has(event.type)) continue;
    let view = views.get(event.sessionId);
    if (!view) {
      view = emptyView(event);
      views.set(event.sessionId, view);
    }
    apply(view, event);
  }
  const sessions = [...views.values()].sort((a, b) => a.session.firstSeq - b.session.firstSeq);
  return { sessions };
}

/** Sessions still in progress, oldest first. A mail that is only read is none. */
export function liveSessions(state: LiveState): SessionView[] {
  return state.sessions.filter((view) => view.outcome === null && !view.observed);
}

/**
 * The session the panel shows: the operator's choice while it is live, else the newest live session,
 * else the latest call (its outcome card stays until the next call), else none.
 */
export function selectSession(state: LiveState, chosen: string | null): SessionView | null {
  const live = liveSessions(state);
  const picked = chosen ? live.find((view) => view.session.id === chosen) : undefined;
  return picked ?? live.at(-1) ?? state.sessions.findLast((view) => !view.observed) ?? null;
}
