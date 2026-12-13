// A scripted meeting joiner over an in-memory meeting (j3-meeting-join-contract): the runner tests and
// the meeting-join conformance suite use it in place of a real way in. No network, no platform: every
// "platform call" is a counter. Fixtures use placeholder names and invented meeting ids only.
import type {
  JoinerAbilities,
  JoinFailure,
  JoinRefusal,
  JoinRequest,
  JoinResult,
  LeaveReason,
  LiveConversation,
  MeetingJoiner,
  MeetingJoinTarget,
  MeetingStateSignal,
  MeetingUtterance,
  RuntimeMeetingMedia,
  TextMeetingMedia,
} from '../../src/contracts/index.js';

/** What the next `join` does. `hold` waits until it is admitted or aborted. */
export type ScriptedJoinStep =
  | { state: 'joined'; media?: 'text' | 'runtime' }
  | { state: 'refused'; reason: JoinRefusal }
  | { state: 'failed'; reason: JoinFailure }
  | { state: 'hold'; waiting?: boolean };

/** A text media: the meeting's transcription in, the receptionist's speech out. */
export interface ScriptedTextMedia extends TextMeetingMedia {
  /** What the receptionist said, in order. */
  readonly spoken: string[];
  readonly interrupts: number;
  readonly closes: number;
  /** Someone in the meeting says something. */
  hear(text: string, speaker?: string): void;
  /** The meeting reports a state. */
  signal(state: MeetingStateSignal): void;
  /** When set, `speak` stays open until `interrupt` or `release`. */
  holdSpeech: boolean;
  /** Finishes a held speech. */
  release(): void;
}

/** A media with its own voice runtime (dial-in): it takes the conversation through `attach`. */
export interface ScriptedRuntimeMedia extends RuntimeMeetingMedia {
  readonly attached: LiveConversation[];
  readonly closes: number;
  signal(state: MeetingStateSignal): void;
}

export interface ScriptedJoiner extends MeetingJoiner {
  readonly id: string;
  /** Platform calls made: `join` and an effective `leave` count, `canJoin` never does. */
  readonly platformCalls: number;
  readonly canJoinCalls: number;
  readonly joinCalls: number;
  /** Every `leave` call, effective or not. */
  readonly leaveCalls: { meetingId: string; reason: LeaveReason }[];
  /** The leaves that reached the meeting: one per meeting at most. */
  readonly effectiveLeaves: number;
  /** The media of the last joined meeting. */
  readonly media: (ScriptedTextMedia | ScriptedRuntimeMedia)[];
  /** Sets what the next joins do, in order; the last step repeats. */
  script(...steps: ScriptedJoinStep[]): void;
  /** Lets a held join in. */
  admit(): void;
  /** Makes `canJoin` answer this. */
  accepts: boolean;
  dispose(): Promise<void>;
}

const ticks = () => new Promise<void>((resolve) => setImmediate(resolve));

export function scriptedTextMedia(): ScriptedTextMedia {
  const utter: ((u: MeetingUtterance) => void)[] = [];
  const states: ((s: MeetingStateSignal) => void)[] = [];
  let held: (() => void) | undefined;
  let closed = false;
  const media: ScriptedTextMedia = {
    kind: 'text',
    spoken: [],
    interrupts: 0,
    closes: 0,
    holdSpeech: false,
    onUtterance: (cb) => void utter.push(cb),
    onState: (cb) => void states.push(cb),
    async speak(text) {
      if (closed) return;
      media.spoken.push(text);
      if (!media.holdSpeech) return;
      await new Promise<void>((resolve) => {
        held = resolve;
      });
    },
    interrupt() {
      (media as { interrupts: number }).interrupts += 1;
      media.release();
    },
    release() {
      const resolve = held;
      held = undefined;
      resolve?.();
    },
    async close() {
      (media as { closes: number }).closes += 1;
      if (closed) return;
      closed = true;
      media.release();
      for (const cb of [...states]) cb('ended');
    },
    hear(text, speaker) {
      if (closed) return;
      for (const cb of [...utter]) cb(speaker === undefined ? { text } : { text, speaker });
    },
    signal(state) {
      for (const cb of [...states]) cb(state);
    },
  };
  return media;
}

export function scriptedRuntimeMedia(): ScriptedRuntimeMedia {
  const states: ((s: MeetingStateSignal) => void)[] = [];
  const media: ScriptedRuntimeMedia = {
    kind: 'runtime',
    attached: [],
    closes: 0,
    onState: (cb) => void states.push(cb),
    async attach(conversation) {
      media.attached.push(conversation);
    },
    async close() {
      (media as { closes: number }).closes += 1;
    },
    signal(state) {
      for (const cb of [...states]) cb(state);
    },
  };
  return media;
}

export interface ScriptedJoinerOptions {
  id?: string;
  abilities?: Partial<JoinerAbilities>;
  steps?: ScriptedJoinStep[];
  /** The kind of media a `joined` step opens by default. */
  media?: 'text' | 'runtime';
}

export function scriptedJoiner(opts: ScriptedJoinerOptions = {}): ScriptedJoiner {
  let steps: ScriptedJoinStep[] = opts.steps ?? [{ state: 'joined' }];
  let next = 0;
  const left = new Set<string>();
  const admits: (() => void)[] = [];
  const counts = { platform: 0, canJoin: 0, join: 0, effective: 0 };
  const defaultMedia = opts.media ?? 'text';

  const open = (kind: 'text' | 'runtime'): JoinResult => {
    const media = kind === 'text' ? scriptedTextMedia() : scriptedRuntimeMedia();
    joiner.media.push(media);
    return { state: 'joined', media };
  };

  const joiner: ScriptedJoiner = {
    id: opts.id ?? 'channel.meeting-scripted',
    abilities: { can_wait: true, labels_speakers: true, reports_participants: true, ...opts.abilities },
    accepts: true,
    leaveCalls: [],
    media: [],
    get platformCalls() {
      return counts.platform;
    },
    get canJoinCalls() {
      return counts.canJoin;
    },
    get joinCalls() {
      return counts.join;
    },
    get effectiveLeaves() {
      return counts.effective;
    },
    script(...s) {
      steps = s;
      next = 0;
    },
    admit() {
      for (const resolve of admits.splice(0)) resolve();
    },
    canJoin(_target: MeetingJoinTarget) {
      counts.canJoin += 1;
      return joiner.accepts;
    },
    async join(req: JoinRequest): Promise<JoinResult> {
      counts.join += 1;
      counts.platform += 1;
      const step = steps[Math.min(next, steps.length - 1)] ?? { state: 'joined' };
      next += 1;
      await ticks();
      if (req.signal.aborted) return { state: 'refused', reason: 'not_admitted' };
      if (step.state === 'joined') return open(step.media ?? defaultMedia);
      if (step.state === 'refused' || step.state === 'failed') return { ...step };
      if (step.waiting !== false && joiner.abilities.can_wait) req.onWaiting();
      const admitted = await new Promise<boolean>((resolve) => {
        admits.push(() => resolve(true));
        req.signal.addEventListener('abort', () => resolve(false), { once: true });
      });
      return admitted && !req.signal.aborted ? open(defaultMedia) : { state: 'refused', reason: 'not_admitted' };
    },
    async leave(meetingId, reason) {
      joiner.leaveCalls.push({ meetingId, reason });
      if (left.has(meetingId)) return;
      left.add(meetingId);
      counts.effective += 1;
      counts.platform += 1;
    },
    async dispose() {
      for (const media of joiner.media) await media.close();
    },
  };
  return joiner;
}

/** A target the scripted joiner takes: an invented link on an example domain. */
export const EXAMPLE_TARGET_LINK = 'https://meet.example.com/j/0000000000?pwd=MARKER-LINK-7f3a';
export const EXAMPLE_DIAL_DIGITS = '0000000000#,,4815162342#';
export const EXAMPLE_DIAL_E164 = '+15555550142';
