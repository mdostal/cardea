// The shared conversation loop of every text joiner (j3-meeting-join-contract, plan section 4.1): a
// joiner whose service transcribes and speaks (browser join, hosted bot) hands the runner a media of
// kind `text`, and this loop runs the conversation over it. One loop, so the turn queue, the silence
// tick, interruption, the closing line, the runtime id and the operator's output behave the same on
// every text joiner.
//
// Rules:
// - The opening line (the runner's fixed announcement) is spoken first. Nothing heard before it has
//   been spoken is a turn, and no model is called for it.
// - Utterances become turns one at a time, in the order they were heard.
// - An utterance heard while the receptionist speaks interrupts that speech.
// - What the meeting's chat holds is dropped here: not a turn, not kept, not answered.
// - A speaker label is the platform's text: it is never put into a turn, a log or an event. The
//   conversation is told it beside the turn, for the operator's transcript (`noteSpeaker`).
// - Lines are spoken one after another. A line that must be heard whole is not interrupted.
// - A forward ends the first conversation but not the meeting: the operator is asked to come, and while
//   the meeting waits what is said is still read for "stop recording" and "leave". If nobody comes, a
//   second conversation on the same media takes a message.
// - The conversation is finished once, however many ways it is ended at the same time.
import type { ContactRef, Turn } from '@cardea/conversation';
import type { CallOutcome, EndHow, LiveConversation } from '../contracts/index.js';
import type {
  MeetingAudioMetric,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../contracts/meeting.js';
import { MeetingEndSchema } from '../contracts/meeting.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import { applyPronunciations, type PronunciationMap } from '../speech/pronunciation.js';
import type { OperatorOutput } from '../takeover/service.js';
import { asksToLeave } from './behaviour/leave-phrase.js';
import { asksToStart, type Welcome, welcomeRoom } from './welcome.js';

/** The runtime id a call record of a text-joined meeting carries. */
export const MEETING_TEXT_RUNTIME_ID = 'meeting.text';

/** How often the loop polls `tick` for silence and duration. */
export const TEXT_SESSION_TICK_MS = 1000;

/** How long the last line may take. A way in that never says it is done does not keep the meeting open. */
export const LAST_LINE_MS = 20_000;

/** Interval timers; tests pass fake ones that fire only when a fake clock moves. */
export interface TextSessionTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** What happens when the conversation's outcome is to bring the operator in, and this way in cannot ring them. */
export interface TextSessionForward {
  /** Asks the operator and tells the meeting. Resolves with the signal that ends the wait. */
  ask(targetId: string): Promise<AbortSignal>;
  /** Nobody came: the conversation that takes a message; undefined when the meeting is being left. */
  message(): Promise<LiveConversation | undefined>;
}

export type MeetingDuplex = (input: {
  pcm: import('../contracts/meeting.js').MeetingPcm;
  media: TextMeetingMedia;
  conversation: LiveConversation;
  contact: ContactRef;
  signal: AbortSignal;
  mayInterrupt(text?: string, speaker?: string): boolean;
  report(metric: MeetingAudioMetric): void;
  onEvent(event: import('../contracts/index.js').RuntimeEvent): void;
  heard(): void;
  held(): boolean;
  failed(): void;
}) => Promise<void>;

export interface TextSessionDeps {
  welcome?: Welcome;
  duplex?: MeetingDuplex;
  heard?(): void;
  held?(): boolean;
  onEvent?(event: import('../contracts/index.js').RuntimeEvent): void;
  media: TextMeetingMedia;
  mayInterrupt?(text?: string, speaker?: string): boolean;
  onAudio?(metric: MeetingAudioMetric): void;
  conversation: LiveConversation;
  contact: ContactRef;
  timers: TextSessionTimers;
  tickMs?: number;
  /** Absent, a forward ends the session like any outcome. */
  forward?: TextSessionForward;
  /** Ends the conversation's record; `how` is what `end` was given, or undefined when the loop ended by itself. */
  finish?(how: EndHow | undefined): Promise<CallOutcome>;
  /** A line was spoken to close the conversation, outside a turn. */
  onSaid?(line: string): void;
  onSpeech?(sessionId: string, speaker: 'caller' | 'agent' | 'none'): void;
  /** Operator pronunciation hints applied strictly to text sent to `media.speak`. */
  pronunciations?: PronunciationMap | (() => PronunciationMap | undefined);
}

export interface TextSession {
  readonly runtimeId: string;
  /** What operator takeover speaks through: the same media, outside a model turn. */
  readonly output: OperatorOutput;
  /** Resolves once the opening line has been spoken (or the session ended before it could be). */
  readonly announced: Promise<void>;
  /** Says a line outside a turn. With `whole`, somebody who speaks meanwhile does not cut it off. */
  say(line: string, opts?: { whole?: boolean }): Promise<void>;
  /** True while a line is being said, or waits to be. */
  speaking(): boolean;
  /** Settles with the conversation's one outcome. */
  readonly done: Promise<CallOutcome>;
  /**
   * Ends the loop: speaks `line` when given and the media can still speak, then finishes the
   * conversation with `how`. Idempotent: a second call returns the same outcome.
   */
  end(how: EndHow, line?: string): Promise<CallOutcome>;
}

const isMeetingEnd = (signal: MeetingStateSignal) => MeetingEndSchema.safeParse(signal).success;

export function startTextSession(deps: TextSessionDeps): TextSession {
  const { media, conversation, contact, timers } = deps;
  const stopper = new AbortController();
  const queue: MeetingUtterance[] = [];
  /** The conversation that is held now: the first, or the one that takes a message after it. */
  let current = conversation;
  let wake: () => void = () => {};
  /** Nothing heard is a turn: the opening line has not been spoken, or the session is over. */
  let deaf = true;
  let speaking: 'reply' | 'line' | 'whole' | undefined;
  let mouth: Promise<void> = Promise.resolve();
  let gone = false;
  let endEvent = false;
  let requested: { how: EndHow; line?: string } | undefined;
  let finished: Promise<CallOutcome> | undefined;

  const kick = () => {
    const resolve = wake;
    wake = () => {};
    resolve();
  };

  const resolvePronunciations = (): PronunciationMap | undefined =>
    typeof deps.pronunciations === 'function' ? deps.pronunciations() : deps.pronunciations;

  function say(text: string, opts: { whole?: boolean; reply?: boolean; speechEnd?: number } = {}): Promise<void> {
    const said = mouth.then(async () => {
      if (gone) return;
      speaking = opts.whole ? 'whole' : opts.reply ? 'reply' : 'line';
      try {
        deps.onSpeech?.(current.sessionId, 'agent');
        const line = applyPronunciations(text, resolvePronunciations());
        if (opts.speechEnd === undefined) await media.speak(line);
        else await media.speak(line, opts.speechEnd);
      } finally {
        speaking = undefined;
        if (!queue.length) deps.onSpeech?.(current.sessionId, 'none');
      }
    });
    mouth = said.catch(() => {});
    return said;
  }

  // Browser TTS supplies no word offsets. Drop the interrupted reply from model
  // history instead of assuming the caller heard a complete answer.
  function interruptible(text?: string, speaker?: string) {
    if (deps.mayInterrupt?.(text, speaker) === false) return false;
    if (deaf || stopper.signal.aborted || !speaking || speaking === 'whole') return false;
    if (media.listen && speaking === 'reply') {
      speaking = 'line';
      current.noteInterrupted?.('');
    }
    return true;
  }

  const welcome = deps.welcome;
  const room =
    welcome &&
    welcomeRoom(welcome, timers, AbortSignal.any([conversation.signal, stopper.signal]), (line) =>
      say(line, { whole: true }),
    );
  let controls = Promise.resolve();
  media.onUtterance((utterance) => {
    if (stopper.signal.aborted || utterance.kind === 'chat') return;
    if (deaf) {
      if (welcome && room?.waiting()) {
        if (asksToStart(utterance.text, welcome.name)) room.request();
        else if (
          detectStopRequest(utterance.text) ||
          asksToLeave(utterance.text, { receptionistName: welcome.name, group: true })
        ) {
          controls = controls
            .then(async () => {
              if (stopper.signal.aborted) return;
              await answer(utterance, stopper.signal);
              if (endEvent) stopper.abort();
            })
            .catch(() => stopper.abort());
        }
      }
      return;
    }
    const text = utterance.text.trim();
    if (text.length === 0) return;
    deps.onSpeech?.(current.sessionId, 'caller');
    current.noteActivity?.();
    if (interruptible(text, utterance.speaker)) media.interrupt();
    if (current.realtime) return;
    queue.push({
      text,
      speechEnd: utterance.speechEnd,
      ...(utterance.speaker === undefined ? {} : { speaker: utterance.speaker }),
    });
    kick();
  });
  media.onState((signal) => {
    if (!isMeetingEnd(signal)) return;
    gone = true;
    requested ??= { how: { by: 'caller_hung_up' } };
    stopper.abort();
  });

  let markAnnounced: () => void = () => {};
  const announced = new Promise<void>((resolve) => {
    markAnnounced = resolve;
  });

  /** Says the opening line, then takes turns until the conversation is decided or the session stops. */
  async function converse(): Promise<void> {
    const held = current;
    try {
      if (room && held === conversation) {
        await room.open();
        await controls;
        if (stopper.signal.aborted || held.signal.aborted) return;
      } else if (held.openingLine !== undefined) await say(held.openingLine);
    } finally {
      deaf = false;
      markAnnounced();
    }
    if (!stopper.signal.aborted && held === conversation) {
      if (held.realtime && deps.duplex && media.pcm) {
        await deps.duplex({
          pcm: media.pcm(),
          media,
          conversation: held,
          contact,
          signal: stopper.signal,
          mayInterrupt: deps.mayInterrupt ?? (() => true),
          report: (metric) => deps.onAudio?.(metric),
          heard: () => deps.heard?.(),
          held: () => deps.held?.() ?? false,
          onEvent: (event) => deps.onEvent?.(event),
          failed: () => stopper.abort(),
        });
      } else media.listen?.(interruptible, (metric) => deps.onAudio?.(metric));
    }
    const timer = timers.setInterval(() => {
      held.tick();
      if (held.outcome() !== undefined) kick();
    }, deps.tickMs ?? TEXT_SESSION_TICK_MS);
    try {
      const stop = AbortSignal.any([held.signal, stopper.signal]);
      await turns(stop, () => held.outcome() !== undefined);
    } finally {
      timers.clearInterval(timer);
    }
  }

  /** Hands what is heard to the conversation, one turn at a time, until `stop` or `over`. */
  async function turns(stop: AbortSignal, over: () => boolean): Promise<void> {
    stop.addEventListener('abort', kick, { once: true });
    for (;;) {
      if (endEvent || stop.aborted || over()) return;
      const heard = queue.shift();
      if (heard === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      await answer(heard, stop);
    }
  }

  async function answer(heard: MeetingUtterance, stop: AbortSignal) {
    const turn: Turn = {
      sessionId: current.sessionId,
      contact,
      modality: 'text',
      parts: [{ type: 'text', text: heard.text, origin: 'party' }],
    };
    if (heard.speaker !== undefined) current.noteSpeaker?.(heard.speaker);
    let speechEnd = heard.speechEnd;
    for await (const event of current.handler(turn, stop)) {
      if (event.type === 'reply') {
        await say(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''), {
          reply: true,
          speechEnd,
        });
        speechEnd = undefined;
      } else if (event.type === 'end') {
        endEvent = true;
      }
    }
  }

  async function loop(): Promise<void> {
    await converse();
    if (conversation.realtime) stopper.abort();
    const action = conversation.outcome()?.action;
    if (deps.forward === undefined || action?.type !== 'forward' || stopper.signal.aborted) return;
    endEvent = false;
    const waited = await deps.forward.ask(action.targetId);
    await turns(AbortSignal.any([waited, stopper.signal]), () => false);
    if (endEvent || stopper.signal.aborted) return;
    const second = await deps.forward.message();
    if (second === undefined || stopper.signal.aborted) return;
    // Said to the one that was waiting; the next one starts with its own question.
    queue.length = 0;
    deaf = true;
    current = second;
    await converse();
  }

  function finish(): Promise<CallOutcome> {
    finished ??= (async () => {
      deaf = true;
      const outcome = current.outcome();
      // A conversation a limit ended between turns had no turn to say its closing line from.
      const line = endEvent ? undefined : (requested?.line ?? outcome?.finalLine);
      if (line !== undefined && !gone) {
        let timer: unknown;
        const late = new Promise<void>((resolve) => {
          timer = timers.setInterval(resolve, LAST_LINE_MS);
        });
        const said = say(line).then(
          () => deps.onSaid?.(line),
          () => {},
        );
        await Promise.race([said, late]);
        timers.clearInterval(timer);
      }
      if (deps.finish !== undefined) return deps.finish(requested?.how);
      return conversation.finish(requested?.how ?? endHow(conversation.outcome()));
    })();
    return finished;
  }

  const done = loop().then(finish, (error: unknown) => finish().then(() => Promise.reject(error)));
  done.catch(() => {});

  const end = (how: EndHow, line?: string): Promise<CallOutcome> => {
    requested ??= { how, ...(line === undefined ? {} : { line }) };
    stopper.abort();
    kick();
    if (speaking !== undefined) media.interrupt();
    return done;
  };

  return {
    runtimeId: MEETING_TEXT_RUNTIME_ID,
    announced,
    done,
    say,
    speaking: () => speaking !== undefined,
    output: {
      operatorSpeech: true,
      speak: (_sessionId, text) => say(text),
      async terminate(_sessionId, _reasonCode, opts) {
        await end({ by: 'operator_ended' }, opts?.speak);
      },
    },
    end,
  };
}

function endHow(outcome: ReturnType<LiveConversation['outcome']>): EndHow {
  if (outcome === undefined) return { by: 'caller_hung_up' };
  if (outcome.action.type === 'forward') {
    return {
      by: 'forward_result',
      result: { targetId: outcome.action.targetId, mode: 'simulated', reached: 'unknown' },
    };
  }
  return { by: 'engine' };
}
