// The recording side of the conversation host (s1-recording-minimum, D26, D42). For each session it
// decides, in code, how the call is recorded; it puts the announcement in front of the greeting
// when audio is recorded; it reads every party turn for a request to stop before the model sees
// the turn; and it keeps the transcript the call record stores.
//
// Trust rules.
// - The model has no recording action. What a caller says is data; the one thing it can cause here
//   is the stop, and the stop is decided by `detectStopRequest`, not by the model.
// - Nothing said on a call starts a recording after a stop, turns one on for a call whose default is
//   off, or writes a setting. Only the operator's control does (operator-start.ts), and never after
//   the caller asked to stop.
// - A receptionist whose recording question is unanswered takes no session at all.
import {
  buildModelInput,
  type EarlyLlmAdapter,
  type LlmAdapter,
  type LlmRequest,
  type RecordingControl,
  startsEarly,
  systemNotice,
  type Turn,
  type TurnHandler,
} from '@cardea/conversation';
import type { AudioHandle, RecordingChange, RecordingMode, RecordingSessions } from './control.js';
import { AUDIO_CAPABLE_CHANNELS } from './paths.js';
import { type RecordingPolicy, recordingNotChosen } from './policy.js';
import { detectStopRequest } from './stop-detector.js';
import {
  type AnnouncedOpening,
  announceRecording,
  type Names,
  type RecordingWording,
  spokenOpening,
} from './wording.js';

/**
 * Said first in the reply to the turn that stopped the recording, so the caller always hears that it
 * was done, whatever the model says. Not said when the carrier could not stop the recording.
 */
export const STOP_ACKNOWLEDGEMENT = 'I have stopped the recording.';

/** What the model is told, once, as a `system_notice` part after recording stopped. Data, not a rule. */
export const STOP_NOTICES: Readonly<Record<RecordingChange['reason'], string>> = Object.freeze({
  caller_request: "recording was stopped at the caller's request",
  operator: 'recording was stopped by the operator',
  carrier_unconfirmed: 'a stop of the recording was requested, but it is not confirmed that the recording stopped',
  carrier_confirmed: 'it is now confirmed that the recording stopped',
  carrier_never_confirmed: 'the carrier never confirmed that the recording stopped',
});

const STOPS = 'If they object to it in other words, say in one short sentence that saying "stop recording" stops it.';

/**
 * What the model is told on a turn that mentions recording and did not stop it, so that it answers truthfully and
 * nobody who objects is passed over. Data like the notices above; the model still cannot stop or start anything.
 */
export const RECORDING_NOW = Object.freeze({
  audio: `the sound of this conversation is being recorded now. If they ask, say yes, and that saying "stop recording" stops it. ${STOPS}`,
  text: `the sound of this conversation is not recorded, but a written transcript is kept. If they ask, say so, and that saying "stop recording" stops that too. ${STOPS}`,
  stopped: 'the recording was stopped and nothing said now is kept. If they ask, say so.',
  unconfirmed: STOP_NOTICES.carrier_unconfirmed,
});
const MENTIONS = /\b(?:record(?:s|ed|er|ing|ings)?|tap(?:e|ed|ing)|transcri\w+|wiretap\w*)\b/i;

/** The longest speaker label kept with a turn. */
export const SPEAKER_MAX_CHARS = 200;

/** The receptionist's recording question is unanswered, so no call goes live. */
export class RecordingNotChosenError extends Error {
  override readonly name = 'RecordingNotChosenError';
  readonly fix: string;
  constructor(receptionist: string) {
    const { message, fix } = recordingNotChosen(receptionist);
    super(`${message} ${fix}`);
    this.fix = fix;
  }
}

/** The carrier's call recording service, addressed by the channel's own reference of a call. */
export interface CallRecorder {
  /**
   * The channel says when the announcement has been heard (`HostRecording.announced`), and the recording starts then.
   * Without it, it starts with the caller's first words after the announcement.
   */
  readonly fromAnnouncement?: true;
  start(channelSessionRef: string): Promise<{
    recordingId: string;
    /** When the recording begins, for one that is gone on with; left out, it begins now. */
    beganAtMs?: number;
    /** Since when nothing is recorded any more, for a recorder that can tell. */
    lostAtMs?(): number | undefined;
    /** Ends this start and no later one of the same recording; `stop` of the recorder when left out. */
    stop?(): Promise<void>;
  }>;
  stop(channelSessionRef: string, recordingId: string): Promise<void>;
  /** In place of `stop` when somebody asked for it: ends the recording and deletes what there is of it (D170). */
  discard?(channelSessionRef: string, recordingId: string): Promise<void>;
  /**
   * Deletes a finished recording at the carrier, for good. Absent when the carrier offers no deletion.
   * Resolves when the carrier no longer has it, also when it was already gone.
   */
  delete?(recordingId: string): Promise<void>;
  /**
   * Streams a finished recording from where it is kept (s7-recording-playback). A
   * `range` (one `bytes=` range) is passed on; the answer says whether the carrier honoured it. Absent
   * when the carrier offers no playback.
   */
  fetch?(recordingId: string, opts?: { range?: string; signal?: AbortSignal }): Promise<RecordingAudio>;
}

/** A recording as the carrier sends it, or as it is kept on this computer. */
export interface RecordingAudio {
  /** 206 when the carrier answered the range asked for, 200 for the whole recording. */
  status: 200 | 206;
  contentType: string;
  contentLength?: number;
  /** The carrier's `Content-Range` of a 206. */
  contentRange?: string;
  body: ReadableStream<Uint8Array>;
}

export interface RecordingPath {
  /** The channel adapter's id. */
  channelId: string;
  /** Whether the voice runtime reports that audio can be recorded. */
  runtimeAudioRecording: boolean;
  /** Whether a carrier recorder is wired. */
  hasRecorder: boolean;
  /** A meeting's way in: what it can record does not depend on the channel it is on (j3-meeting-screening). */
  meeting?: boolean;
}

/**
 * How a call on this path is recorded. Audio needs all of: the receptionist's default is on, the
 * runtime reports audio recording, the channel is a phone channel or a meeting's, and a recorder is wired.
 * Anything else is a transcript only. An unanswered question is refused.
 */
export function decideRecording(receptionist: string, policy: RecordingPolicy, path: RecordingPath): RecordingMode {
  if (policy.audioDefault === null) throw new RecordingNotChosenError(receptionist);
  const audio =
    policy.audioDefault === true &&
    path.runtimeAudioRecording &&
    path.hasRecorder &&
    (path.meeting === true || AUDIO_CAPABLE_CHANNELS.includes(path.channelId));
  return audio ? 'audio' : 'transcript_only';
}

/** The greeting as spoken: with the announcement in the chosen wording whenever audio is recorded. It cannot be left out. */
export function announcedGreeting(
  mode: RecordingMode,
  greeting: string | undefined,
  wording?: RecordingWording,
  names?: Names,
): string | undefined {
  return mode === 'audio' ? spokenOpening(announceRecording(wording, greeting, names)) : greeting;
}

/** How many answered calls whose conversation has not begun are remembered with what they were told. */
const TOLD_MAX = 500;

export interface HostRecordingDeps extends Omit<RecordingPath, 'hasRecorder'> {
  /** The receptionist these sessions belong to, for messages. */
  receptionist: string;
  /** The receptionist's recording policy, read as each session starts. */
  policy(): Promise<RecordingPolicy>;
  /**
   * The path's own opening line says what is recorded, as a meeting's does (`kept`): the announcement of
   * a call is not put before it.
   */
  ownAnnouncement?: boolean;
  /**
   * Nothing may be said here (a meeting it only listens in, PANT-4301): a request to stop is carried out without the
   * words that say so. Whoever wires this tells the operator.
   */
  silent?(): boolean;
  /** What is said now is not to be written down: the meeting was told goodbye (PANT-4301). */
  unkept?(text: string): boolean;
  sessions: RecordingSessions;
  /** The control a caller's request reaches: built with reason `caller_request`. */
  callerStop: RecordingControl;
  recorder?: CallRecorder;
  /**
   * Whether the people there were told that the sound is recorded (a meeting's opening can go without, PANT-4311). No
   * sound is recorded before. Left out, the announcement in front of the greeting has said so.
   */
  toldOfSound?(): boolean;
  /** Who said "stop recording" earlier in the same meeting (PANT-4247): the next session of it begins stopped. */
  silenced?(): 'caller' | 'operator' | undefined;
  /** Receives failures, never anything that was said. */
  warn?(error: unknown, message: string): void;
}

/** One session's recording, as the host wires it into the conversation it builds. */
export interface SessionRecording {
  readonly mode: RecordingMode;
  /** The session's model, given the stop notice as a `system_notice` part on the turn after a stop. */
  llm(inner: LlmAdapter): LlmAdapter;
  /** The session's turn handler, with the stop detector in front of it and the transcript kept behind it. */
  handler(inner: TurnHandler): TurnHandler;
  /** The session's opening line, announced when audio is recorded, and kept as the transcript's first line. */
  openingLine(line: string, names?: Names): string;
  /** Who is speaking in the next turn, by the platform's label: kept with that turn, as untrusted text. */
  noteSpeaker(label: string, saidAt?: number): void;
  /**
   * Keeps one line of a conversation that does not run through `handler` (a speech-to-speech runtime,
   * PANT-2921): what the caller said, or what they heard.
   */
  noteLine(role: 'party' | 'assistant', text: string): void;
  /** Whether the caller's latest line was kept: not once recording is stopped, and then no copy of it is either. */
  keptLine(): boolean;
  /** `noteLine` of what the caller said, with the stop detector behind it: such a conversation has no turn that is read. */
  heardLine(text: string): void;
  /** The acknowledgement of a stop asked for in `heardLine`, once, for the runtime to say word for word. */
  dueLine(): string | undefined;
  /** What the transcript would keep of this line now; undefined while it keeps nothing. Keeps nothing itself. */
  keptWords(line: { party: Turn } | { said: string }): string | undefined;
  /** The session is over: the carrier recording stops. Never rejects. */
  finish(): Promise<void>;
}

export interface HostRecording {
  /** How a new call on this path would be recorded; rejects with `RecordingNotChosenError`. */
  mode(): Promise<RecordingMode>;
  /**
   * What a channel that speaks its own greeting must say for a new call: the greeting with the announcement in it,
   * or nothing when no audio is recorded. With the channel's reference of the call, the answer holds for that call:
   * its record keeps these words, and a call that was told nothing is not recorded, whatever is chosen meanwhile.
   */
  announcement(call?: {
    channelSessionRef?: string;
    greeting?: string | undefined;
    /** The names in the greeting, read only when it is announced (`announceRecording`). */
    names?: () => Promise<Names>;
  }): Promise<AnnouncedOpening | undefined>;
  /** What is being kept of a channel session now; undefined when no session of it is live. */
  kept(channelSessionRef: string): { notes: boolean; audio: boolean } | undefined;
  /**
   * The caller has heard the announcement: the recording of this channel session may start. With `heard` false it was
   * not heard, and the call keeps a transcript only. Never rejects.
   */
  announced(channelSessionRef: string, heard?: boolean): void;
  /** The call is about to be put through: its recording ends first. Never rejects. */
  leaving(channelSessionRef: string): Promise<void>;
  /** Somebody asked for it to stop where no conversation reads it: after a hand-over to the operator. Never rejects. */
  askedToStop(channelSessionRef: string): Promise<void>;
  /** Starts a carrier recording of a live session; undefined on a path where audio cannot be recorded. */
  audioStarter(sessionId: string): (() => Promise<AudioHandle>) | undefined;
  /** Starts a session's recording state; rejects with `RecordingNotChosenError` before anything is created. */
  begin(init: {
    sessionId: string;
    channelSessionRef: string;
    /** What the transcript keeps of a turn in place of its text, such as a covered passphrase attempt. */
    cover?: (turn: Turn) => string | undefined;
  }): Promise<SessionRecording>;
}

export function createHostRecording(deps: HostRecordingDeps): HostRecording {
  const { sessions } = deps;
  const warn = deps.warn ?? (() => {});
  /** The live session that owns the recording of each channel session (one call can hold two sessions). */
  const owners = new Map<string, string>();
  /** The channel's own reference of each live session. */
  const refs = new Map<string, string>();
  /** What each answered call was told before its conversation begins; `undefined` when it was told nothing. */
  const told = new Map<string, AnnouncedOpening | undefined>();
  const canRecordAudio =
    deps.recorder !== undefined &&
    deps.runtimeAudioRecording &&
    (deps.meeting === true || AUDIO_CAPABLE_CHANNELS.includes(deps.channelId));

  const starter = (channelSessionRef: string, recorder: CallRecorder) => async (): Promise<AudioHandle> => {
    const { recordingId, ...told } = await recorder.start(channelSessionRef);
    return {
      recordingId,
      ...told,
      stop: () => told.stop?.() ?? recorder.stop(channelSessionRef, recordingId),
      ...(recorder.discard === undefined ? {} : { discard: () => recorder.discard?.(channelSessionRef, recordingId) }),
    };
  };

  const decide = (policy: RecordingPolicy): RecordingMode =>
    decideRecording(deps.receptionist, policy, {
      channelId: deps.channelId,
      runtimeAudioRecording: deps.runtimeAudioRecording,
      hasRecorder: deps.recorder !== undefined,
      ...(deps.meeting === undefined ? {} : { meeting: deps.meeting }),
    });

  return {
    mode: async () => decide(await deps.policy()),
    async announcement({ channelSessionRef, greeting, names } = {}) {
      const policy = await deps.policy();
      const opening =
        decide(policy) === 'audio' ? announceRecording(policy.wording, greeting, await names?.()) : undefined;
      if (channelSessionRef === undefined) return opening;
      // Asked twice for one call, the first answer is the one that is said.
      if (told.has(channelSessionRef)) return told.get(channelSessionRef);
      const [oldest] = told.keys();
      if (oldest !== undefined && told.size >= TOLD_MAX) told.delete(oldest);
      told.set(channelSessionRef, opening);
      return opening;
    },
    kept(channelSessionRef) {
      const owner = owners.get(channelSessionRef);
      const state = owner === undefined ? undefined : sessions.state(owner);
      if (owner === undefined || state === undefined) return undefined;
      const notes = state === 'recording';
      return { notes, audio: notes && sessions.mode(owner) === 'audio' && !sessions.audioLost(owner) };
    },
    announced(channelSessionRef, heard = true) {
      const owner = owners.get(channelSessionRef);
      const { recorder } = deps;
      if (owner === undefined || recorder === undefined || sessions.mode(owner) !== 'audio') return;
      if (deps.toldOfSound?.() === false) return;
      void sessions.startAudio(
        owner,
        heard
          ? starter(channelSessionRef, recorder)
          : async () => {
              throw new Error('the announcement was not heard');
            },
      );
    },
    async leaving(channelSessionRef) {
      const owner = owners.get(channelSessionRef);
      if (owner !== undefined) await sessions.endAudio(owner);
    },
    async askedToStop(channelSessionRef) {
      const owner = owners.get(channelSessionRef);
      if (owner === undefined) return;
      try {
        await deps.callerStop.stop(owner);
      } catch (error) {
        warn(error, 'a request to stop recording was not fully carried out');
      }
    },
    audioStarter(sessionId) {
      const ref = refs.get(sessionId);
      return canRecordAudio && deps.recorder !== undefined && ref !== undefined
        ? starter(ref, deps.recorder)
        : undefined;
    },

    async begin({ sessionId, channelSessionRef, cover }) {
      const policy = await deps.policy();
      const answered = told.has(channelSessionRef);
      const opening = told.get(channelSessionRef);
      told.delete(channelSessionRef);
      const wanted = decide(policy);
      const decided = answered && opening === undefined ? 'transcript_only' : wanted;
      const owner = owners.get(channelSessionRef);
      const joins = owner !== undefined && sessions.state(owner) !== undefined;
      sessions.open(sessionId, {
        mode: decided,
        ...(joins ? { sharedWith: owner } : {}),
        stopped: deps.silenced?.(),
      });
      if (!joins) owners.set(channelSessionRef, sessionId);
      refs.set(sessionId, channelSessionRef);
      const recorder = deps.recorder;
      let turns = 0;
      let lineKept = true;
      let speaker: string | undefined;
      /** When the next turn was begun to be said, in the clock's milliseconds, where the channel knows. */
      let saidAt: number | undefined;
      /** True while a turn is answered whose model calls carry the stop notice. */
      let notice: RecordingChange['reason'] | undefined;

      /** A stop asked for in a conversation without turns, still to be answered. */
      let answerStop = false;

      const startAudio = (): void => {
        if (recorder === undefined || sessions.mode(sessionId) !== 'audio' || deps.toldOfSound?.() === false) return;
        // Not awaited: a turn never waits for the carrier.
        void sessions.startAudio(sessionId, starter(channelSessionRef, recorder));
      };

      /** How recording stands, when the caller's latest words mention it. Read from the request, so an early call has it too. */
      const standing = (req: LlmRequest<unknown>): string | undefined => {
        const latest = req.input.context.findLast((part) => part.origin === 'party');
        if (latest?.type !== 'text' || !MENTIONS.test(latest.text)) return undefined;
        const state = sessions.state(sessionId);
        if (state !== 'recording')
          return sessions.unconfirmed(sessionId) ? RECORDING_NOW.unconfirmed : RECORDING_NOW.stopped;
        return RECORDING_NOW[sessions.mode(sessionId) === 'audio' ? 'audio' : 'text'];
      };

      async function* handle(inner: TurnHandler, turn: Parameters<TurnHandler>[0], signal: AbortSignal) {
        turns += 1;
        const said = turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ');
        let acknowledge = false;
        const unkept = deps.unkept?.(said) === true;
        // The turn that asks to stop is kept; nothing after it is.
        lineKept = !unkept && sessions.state(sessionId) !== 'stopped';
        if (!unkept) sessions.noteTurn(sessionId, 'party', (cover?.(turn) ?? said).trim(), speaker, saidAt);
        speaker = undefined;
        saidAt = undefined;
        // Asked once: after the caller's own stop there is nothing left that a second request could
        // stop. After the operator's, it still makes the stop final.
        if (!sessions.stoppedByCaller(sessionId) && detectStopRequest(said)) {
          try {
            await deps.callerStop.stop(sessionId);
            acknowledge = true;
          } catch (error) {
            warn(error, "a caller's request to stop recording was not fully carried out");
          }
        } else if (turns === 1 && recorder?.fromAnnouncement !== true) {
          // The first turn arrives after the announcement was spoken: only now may audio be recorded.
          startAudio();
        }
        // The carrier confirmed the caller's stop after the turn that asked: now it can be said.
        if (sessions.takeLateStop(sessionId)) acknowledge = true;
        if (deps.silent?.() === true) acknowledge = false;
        notice = sessions.takeNotice(sessionId);
        try {
          for await (const event of inner(turn, signal)) {
            if (event.type === 'reply') {
              const reply = event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
              sessions.noteTurn(sessionId, 'assistant', reply);
            }
            if (acknowledge && event.type === 'reply') {
              acknowledge = false;
              const first = {
                type: 'text' as const,
                text: `${STOP_ACKNOWLEDGEMENT} `,
                origin: 'system_notice' as const,
              };
              yield { ...event, reply: { ...event.reply, parts: [first, ...event.reply.parts] } };
            } else {
              yield event;
            }
          }
          // Nobody answers the turn (an operator holds the conversation): the caller is still told.
          if (acknowledge && !signal.aborted) {
            const parts = [{ type: 'text' as const, text: STOP_ACKNOWLEDGEMENT, origin: 'system_notice' as const }];
            yield { type: 'reply' as const, reply: { sessionId, parts } };
          }
        } finally {
          notice = undefined;
        }
      }

      const noteLine = (role: 'party' | 'assistant', text: string): void => {
        const line = text.trim();
        const unkept = role === 'party' && deps.unkept?.(line) === true;
        if (role === 'party') lineKept = !unkept && sessions.state(sessionId) !== 'stopped';
        if (line !== '' && !unkept) sessions.noteTurn(sessionId, role, line);
      };

      return {
        mode: sessions.mode(sessionId) ?? decided,
        llm: (inner) => {
          const noticed = <T>(req: LlmRequest<T>): LlmRequest<T> => {
            const told = notice === undefined ? standing(req) : STOP_NOTICES[notice];
            return told === undefined
              ? req
              : { ...req, input: buildModelInput(req.input.rules, [...req.input.context, systemNotice(told)]) };
          };
          const adapter: LlmAdapter = {
            id: inner.id,
            ...(inner.streams === undefined ? {} : { streams: inner.streams }),
            generate: (req) => inner.generate(noticed(req)),
          };
          // An early call asks what the turn's own call would ask now (PANT-3435).
          if (!startsEarly(inner)) return adapter;
          const early: EarlyLlmAdapter = { ...adapter, early: (req, call) => inner.early(noticed(req), call) };
          return early;
        },
        handler: (inner) => (turn, signal) => handle(inner, turn, signal),
        openingLine(line, names) {
          const spoken =
            joins || deps.ownAnnouncement === true
              ? line
              : opening !== undefined
                ? spokenOpening(opening)
                : (announcedGreeting(sessions.mode(sessionId) ?? decided, line, policy.wording, names) ?? line);
          sessions.noteTurn(sessionId, 'assistant', spoken);
          return spoken;
        },
        noteLine,
        keptWords(line) {
          if (sessions.state(sessionId) !== 'recording') return undefined;
          if ('said' in line) return line.said;
          const said = line.party.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ');
          return (cover?.(line.party) ?? said).trim();
        },
        keptLine: () => lineKept,
        heardLine(text) {
          noteLine('party', text);
          if (sessions.stoppedByCaller(sessionId) || !detectStopRequest(text)) return;
          void deps.callerStop.stop(sessionId).then(
            () => {
              answerStop = true;
            },
            (error: unknown) => warn(error, "a caller's request to stop recording was not fully carried out"),
          );
        },
        dueLine() {
          if (sessions.takeLateStop(sessionId)) answerStop = true;
          if (!answerStop) return undefined;
          answerStop = false;
          if (deps.silent?.() === true) return undefined;
          return STOP_ACKNOWLEDGEMENT;
        },
        noteSpeaker(label, at) {
          saidAt = at;
          // A platform's text: one line of it, and not more than a name needs.
          const plain = label.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
          speaker = plain === '' ? undefined : plain.slice(0, SPEAKER_MAX_CHARS);
        },
        async finish() {
          if (owners.get(channelSessionRef) === sessionId) owners.delete(channelSessionRef);
          refs.delete(sessionId);
          try {
            await sessions.end(sessionId);
          } catch (error) {
            warn(error, 'ending a recording failed');
          }
        },
      };
    },
  };
}
