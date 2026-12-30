// One LiveKit voice session (s1-livekit-runtime): binds the link from one
// worker job (one room, one participant) to one engine conversation. The
// worker sends the caller's final transcripts; each runs through the engine
// LLM node and its text goes back as chunks for the worker to speak. Pure:
// no LiveKit import.
//
// Trust boundary: transcripts and heard text are the caller's; the bridge
// makes them `origin: "party"` parts.
import type { ContactRef, GuardReasonCode } from '@cardea/conversation';
import {
  closingWords,
  type EndHow,
  type LiveConversation,
  NEVER_SILENT_LINES,
  type RuntimeEvent,
  WAIT_LINE_AFTER_MS,
  waitLines,
} from '../../../contracts/index.js';
import { createEngineLlmNode } from './bridge.js';
import type { CardeaLink, WorkerMessage } from './link.js';

/** Interval timers, injected so tests drive them with a fake clock. */
export interface VoiceTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** The slice of a logger the session uses; pino's `warn` fits. */
export interface VoiceLog {
  warn(fields: Record<string, unknown>, msg: string): void;
}

export interface VoiceSessionOptions {
  phone?: boolean;
  contact: ContactRef;
  timers: VoiceTimers;
  onEvent(e: RuntimeEvent): void;
  labelOf?(targetId: string): string | undefined;
  /** A turn still running after this long gets the wait line (PANT-2780); default `WAIT_LINE_AFTER_MS`. */
  waitLineAfterMs?: number;
  log?: VoiceLog;
}

/** How and why a session ended, and the `EndHow` the conversation is finished with. */
export interface VoiceEnd {
  by: 'caller' | 'engine' | 'error';
  reasonCode: string;
  how: EndHow;
}

export interface VoiceSession {
  readonly sessionId: string;
  /** Resolves once, when the session has ended from either side. */
  readonly done: Promise<VoiceEnd>;
  /** Says the opening line before the caller speaks. */
  greet(line: string): void;
  /** The kill path: speaks `speak` if given and tells the worker to hang up. Idempotent; never waits on the model. */
  terminate(reasonCode: string, opts?: { speak?: string }): void;
}

/**
 * How often the session polls the conversation for silence and duration limits. While the worker
 * reports that the receptionist or the caller is speaking, each poll first tells the engine so.
 */
export const TICK_MS = 1000;

const quietLog: VoiceLog = { warn: () => {} };

export function createVoiceSession(
  link: CardeaLink,
  conversation: LiveConversation,
  opts: VoiceSessionOptions,
): VoiceSession {
  const log = opts.log ?? quietLog;
  const node = createEngineLlmNode(conversation, { phone: opts.phone, contact: opts.contact, labelOf: opts.labelOf });

  let ended = false;
  let inFlight: AbortController | undefined;
  let queue: Promise<void> = Promise.resolve();
  /** Who is speaking right now, as the worker last reported it. */
  const speaking = { agent: false, caller: false };

  let resolveDone: (end: VoiceEnd) => void = () => {};
  const done = new Promise<VoiceEnd>((resolve) => {
    resolveDone = resolve;
  });

  const send: CardeaLink['send'] = (message) => {
    if (!link.isOpen()) return;
    try {
      link.send(message);
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'voice link send failed');
    }
  };

  const emit = (event: RuntimeEvent): void => {
    try {
      opts.onEvent(event);
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'runtime event handler threw');
    }
  };

  /** Ends the session once: optional closing lines, then hang up (unless the caller already left). */
  const finish = (end: VoiceEnd, closing: readonly string[] = []): void => {
    if (ended) return;
    ended = true;
    for (const text of waitingTurns.values()) conversation.lastWords?.(text);
    timers.clear();
    inFlight?.abort();
    if (end.by !== 'caller') {
      for (const text of closing) send({ t: 'say', text });
      send({ t: 'hangup' });
    }
    emit({ type: 'ended', by: end.by });
    resolveDone(end);
  };

  const endFromEngine = (): void => {
    const outcome = conversation.outcome();
    const reasonCode = outcome ? `${outcome.cause}:${outcome.action.type}` : 'engine_ended';
    const how: EndHow =
      !opts.phone && outcome?.action.type === 'forward'
        ? { by: 'forward_result', result: { targetId: outcome.action.targetId, mode: 'simulated', reached: 'unknown' } }
        : { by: 'engine' };
    // A conversation a limit or the monitor ended between turns had no turn to say its closing line from.
    finish({ by: 'engine', reasonCode, how }, closingWords(outcome, conversation.farewell));
  };

  const endForLimit = (reason: GuardReasonCode): void => {
    finish(
      { by: 'engine', reasonCode: reason, how: { by: 'engine' } },
      closingWords(conversation.outcome(), conversation.farewell),
    );
  };

  const waits = waitLines();
  /** Turns that wait for the one before: their words are kept when the call ends first (PANT-4295). */
  const waitingTurns = new Map<number, string>();
  const runTurn = async (id: number, text: string): Promise<void> => {
    if (ended) {
      send({ t: 'turn_done', id });
      return;
    }
    waitingTurns.delete(id);
    const abort = new AbortController();
    inFlight = abort;
    let end: VoiceEnd | undefined;
    // A slow model is not silence (PANT-2780): past the wait, the caller hears one wait line, once. It
    // goes out as the start of this turn's reply stream, so the reply follows it in the same breath.
    const waiting = opts.timers.setInterval(
      () => {
        opts.timers.clearInterval(waiting);
        if (!ended && !abort.signal.aborted) send({ t: 'chunk', id, text: `${waits.next()} ` });
      },
      waits.after(conversation.waitLineAfterMs ?? opts.waitLineAfterMs ?? WAIT_LINE_AFTER_MS),
    );
    try {
      for await (const chunk of node(text, abort.signal)) {
        if (chunk.type === 'text') send({ t: 'chunk', id, text: chunk.text });
        else end = { by: chunk.by, reasonCode: chunk.reasonCode, how: chunk.how };
      }
    } finally {
      opts.timers.clearInterval(waiting);
      if (inFlight === abort) inFlight = undefined;
    }
    // The worker closes its reply stream on `turn_done`, so it always goes out, interrupted or not.
    send({ t: 'turn_done', id });
    if (end) finish(end);
  };

  const onMessage = (message: WorkerMessage): void => {
    switch (message.t) {
      case 'turn':
        waitingTurns.set(message.id, message.text);
        queue = queue.then(() =>
          runTurn(message.id, message.text).catch((error: unknown) => {
            log.warn({ err: (error as Error).message }, 'turn failed');
            // The call does not just drop (PANT-2780): the caller is told before the hang-up.
            finish({ by: 'error', reasonCode: 'turn_failed', how: { by: 'engine' } }, [NEVER_SILENT_LINES.failure]);
          }),
        );
        return;
      case 'interrupted':
        inFlight?.abort();
        conversation.noteInterrupted?.(message.heard);
        emit({ type: 'barge_in', heardText: message.heard });
        return;
      case 'first_audio':
        emit({ type: 'first_audio', atMs: message.atMs });
        return;
      case 'speaking':
        speaking[message.who] = message.on;
        emit({ type: 'speech', speaker: speaking.caller ? 'caller' : speaking.agent ? 'agent' : 'none' });
        // Starting or stopping, the silence limit counts from this moment.
        conversation.noteActivity?.();
        return;
      case 'left':
        finish({ by: 'caller', reasonCode: 'caller_left', how: { by: 'caller_hung_up' } });
        return;
    }
  };

  const timers = (() => {
    const handle = opts.timers.setInterval(() => {
      if (ended) return;
      // Speech is not silence. The duration limit is not held back by this, so a worker stuck on
      // "speaking" cannot keep the call open past it.
      if (speaking.agent || speaking.caller) conversation.noteActivity?.();
      const verdict = conversation.tick();
      if (verdict && (verdict.verdict === 'end' || verdict.verdict === 'handoff')) return endForLimit(verdict.reason);
      const quiet = conversation.quietLine?.();
      if (quiet !== undefined) send({ t: 'say', text: quiet });
    }, TICK_MS);
    let cleared = false;
    return {
      clear() {
        if (cleared) return;
        cleared = true;
        opts.timers.clearInterval(handle);
      },
    };
  })();

  link.onMessage((message) => {
    if (!ended) onMessage(message);
  });

  link.onClose(() => {
    finish({ by: 'caller', reasonCode: 'caller_hung_up', how: { by: 'caller_hung_up' } });
  });

  conversation.signal.addEventListener(
    'abort',
    () => {
      // After the turn that ended it, if any, so its closing line goes first.
      queue = queue.then(() => {
        if (!ended) endFromEngine();
      });
    },
    { once: true },
  );

  return {
    sessionId: conversation.sessionId,
    done,
    greet(line) {
      if (!ended && line.trim() !== '') send({ t: 'say', text: line });
    },
    terminate(reasonCode, terminateOpts) {
      finish({ by: 'engine', reasonCode, how: { by: 'engine' } }, terminateOpts?.speak ? [terminateOpts.speak] : []);
    },
  };
}
