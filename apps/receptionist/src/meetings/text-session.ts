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
// - A speaker label is the platform's text: it is never put into a turn, a log or an event.
// - The conversation is finished once, however many ways it is ended at the same time.
import type { ContactRef, Turn } from '@cardea/conversation';
import type { CallOutcome, EndHow, LiveConversation } from '../contracts/index.js';
import type { MeetingStateSignal, TextMeetingMedia } from '../contracts/meeting.js';
import { MeetingEndSchema } from '../contracts/meeting.js';
import type { OperatorOutput } from '../takeover/service.js';

/** The runtime id a call record of a text-joined meeting carries. */
export const MEETING_TEXT_RUNTIME_ID = 'meeting.text';

/** How often the loop polls `tick` for silence and duration. */
export const TEXT_SESSION_TICK_MS = 1000;

/** Interval timers; tests pass fake ones that fire only when a fake clock moves. */
export interface TextSessionTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface TextSessionDeps {
  media: TextMeetingMedia;
  conversation: LiveConversation;
  contact: ContactRef;
  timers: TextSessionTimers;
  tickMs?: number;
}

export interface TextSession {
  readonly runtimeId: string;
  /** What operator takeover speaks through: the same media, outside a model turn. */
  readonly output: OperatorOutput;
  /** Resolves once the opening line has been spoken (or the session ended before it could be). */
  readonly announced: Promise<void>;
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
  const stop = AbortSignal.any([conversation.signal, stopper.signal]);
  const queue: string[] = [];
  let wake: () => void = () => {};
  let announcedFlag = false;
  let speaking = false;
  let gone = false;
  let endEvent = false;
  let requested: { how: EndHow; line?: string } | undefined;
  let finished: Promise<CallOutcome> | undefined;

  const kick = () => {
    const resolve = wake;
    wake = () => {};
    resolve();
  };
  stop.addEventListener('abort', kick, { once: true });

  async function say(text: string): Promise<void> {
    if (gone) return;
    speaking = true;
    try {
      await media.speak(text);
    } finally {
      speaking = false;
    }
  }

  media.onUtterance((utterance) => {
    if (!announcedFlag || stop.aborted) return;
    const text = utterance.text.trim();
    if (text.length === 0) return;
    conversation.noteActivity?.();
    if (speaking) media.interrupt();
    queue.push(text);
    kick();
  });
  media.onState((signal) => {
    if (!isMeetingEnd(signal)) return;
    gone = true;
    requested ??= { how: { by: 'caller_hung_up' } };
    stopper.abort();
  });

  /** The next utterance, or `undefined` once the loop must stop. */
  async function next(): Promise<string | undefined> {
    for (;;) {
      if (stop.aborted || conversation.outcome() !== undefined) return undefined;
      const text = queue.shift();
      if (text !== undefined) return text;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  }

  let markAnnounced: () => void = () => {};
  const announced = new Promise<void>((resolve) => {
    markAnnounced = resolve;
  });

  async function loop(): Promise<void> {
    try {
      if (conversation.openingLine !== undefined) await say(conversation.openingLine);
    } finally {
      announcedFlag = true;
      markAnnounced();
    }
    const timer = timers.setInterval(() => {
      conversation.tick();
      if (conversation.outcome() !== undefined) kick();
    }, deps.tickMs ?? TEXT_SESSION_TICK_MS);
    try {
      for (;;) {
        const text = await next();
        if (text === undefined) break;
        const turn: Turn = {
          sessionId: conversation.sessionId,
          contact,
          modality: 'text',
          parts: [{ type: 'text', text, origin: 'party' }],
        };
        for await (const event of conversation.handler(turn, stop)) {
          if (event.type === 'reply') {
            await say(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''));
          } else if (event.type === 'end') {
            endEvent = true;
          }
        }
        if (endEvent) break;
      }
    } finally {
      timers.clearInterval(timer);
    }
  }

  function finish(): Promise<CallOutcome> {
    finished ??= (async () => {
      const outcome = conversation.outcome();
      // A conversation a limit ended between turns had no turn to say its closing line from.
      if (outcome?.finalLine !== undefined && !endEvent) await say(outcome.finalLine).catch(() => {});
      else if (requested?.line !== undefined) await say(requested.line).catch(() => {});
      return conversation.finish(requested?.how ?? endHow(outcome));
    })();
    return finished;
  }

  const done = loop().then(finish, (error: unknown) => finish().then(() => Promise.reject(error)));
  done.catch(() => {});

  return {
    runtimeId: MEETING_TEXT_RUNTIME_ID,
    announced,
    done,
    output: {
      operatorSpeech: true,
      speak: (_sessionId, text) => say(text),
      async terminate(_sessionId, _reasonCode, opts) {
        requested ??= { how: { by: 'operator_ended' }, ...(opts?.speak === undefined ? {} : { line: opts.speak }) };
        stopper.abort();
        await done;
      },
    },
    end(how, line) {
      requested ??= { how, ...(line === undefined ? {} : { line }) };
      stopper.abort();
      return done;
    },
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
