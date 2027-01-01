// One carrier-run speech session (s1-carrier-speech-runtime): the carrier
// turns the caller's speech into `prompt` messages and speaks our `text`
// messages. This binds that protocol to one engine conversation over an
// abstract socket; the phone channel owns the real WebSocket.
//
// Trust boundary: every prompt and digit is the caller's, so it becomes an
// `origin: "party"` part whatever it says. Handoff data carries ids only.
import {
  type Clock,
  type ContactRef,
  type ContentPart,
  type ConversationOutcome,
  defaultLimits,
  type GuardReasonCode,
  mayBeLeaving,
  runTurnWithSession,
  type Turn,
} from '@cardea/conversation';
import {
  closingWords,
  type LiveConversation,
  NEVER_SILENT_LINES,
  type RuntimeEvent,
  WAIT_LINE_AFTER_MS,
  waitLines,
} from '../../../contracts/index.js';
import {
  decodeInbound,
  endMessage,
  type HandoffData,
  HandoffDataSchema,
  type InboundMessage,
  type SetupMessage,
  textMessage,
} from './codec.js';
import { speechMs } from './speech-time.js';

/** The socket the channel hands the runtime: one carrier connection, text frames only. */
export interface RelaySocket {
  onMessage(cb: (text: string) => void): void;
  /** `broke`: we closed it because listening or speaking failed, not the other party (PANT-4160). */
  onClose(cb: (broke?: boolean) => void): void;
  send(text: string): void;
  close(code: number): void;
  isOpen(): boolean;
  /** Starts making the sound of words that are probably said next, and plays nothing (PANT-4120). */
  prepare?(words: string): void;
}

/** Interval timers, injected so tests drive them with a fake clock. */
export interface RelayTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** The slice of a logger the session uses; pino's `warn` fits. `info` is for a channel's own closed words. */
export interface RelayLog {
  info?(fields: Record<string, unknown>, msg: string): void;
  warn(fields: Record<string, unknown>, msg: string): void;
}

export interface RelaySessionOptions {
  contact: ContactRef;
  clock: Clock;
  timers: RelayTimers;
  onEvent(e: RuntimeEvent): void;
  /** Key presses allowed in any 60 seconds; past it the session ends with `DTMF_LIMIT_LINE`. */
  maxDtmfPerMinute?: number;
  /** Sent on every `text` message when set; otherwise the carrier's own setting applies. */
  interruptible?: boolean;
  /** A turn still running after this long gets the wait line (PANT-2780); default `WAIT_LINE_AFTER_MS`. */
  waitLineAfterMs?: number;
  log?: RelayLog;
}

/** How and why a session ended, and what it handed back to the carrier. */
export interface RelayEnd {
  by: 'caller' | 'engine' | 'carrier' | 'error';
  reasonCode: string;
  handoff?: HandoffData;
}

export interface RelaySession {
  readonly sessionId: string;
  /** Resolves once, when the session has ended from either side. */
  readonly done: Promise<RelayEnd>;
  /** The carrier's `setup` message, once it arrived. Caller data: `from` and `to` are never spoken or logged. */
  setup(): SetupMessage | undefined;
  /** The kill path: speaks `speak` if given, sends `end`, closes. Idempotent; never waits on the model. */
  terminate(reasonCode: string, opts?: { speak?: string }): Promise<void>;
  /**
   * Speaks a line now, outside a model turn: one whole `text` message. The lines of a model turn are
   * sent together, so it never lands inside one. Throws once the session has ended.
   */
  speak(text: string): void;
  /** Speaks `speak` if given and ends the session with a forward handoff for this target id. Throws once the session has ended. */
  handOff(targetId: string, opts?: { speak?: string }): void;
}

/** The line spoken when the caller presses keys faster than the limit allows. */
export const DTMF_LIMIT_LINE = 'Too many key presses. Goodbye.';

/** The reason code of a session the operator ended by putting the call through. */
export const OPERATOR_FORWARD = 'operator_forward';

/** How often the session polls the conversation for silence and duration limits. */
export const TICK_MS = 1000;

const DTMF_WINDOW_MS = 60_000;
const NORMAL_CLOSE = 1000;
/** Sound holds the line after a goodbye for this long at most, so a radio does not keep a call open. */
const SOUND_HOLDS_MS = 10_000;

const quietLog: RelayLog = { warn: () => {} };

/** The handoff data for an engine outcome: kind and operator target id, never a number. */
export function handoffFor(outcome: ConversationOutcome | undefined): HandoffData {
  const action = outcome?.action;
  if (action?.type === 'forward') {
    const data = { v: 1 as const, kind: 'forward' as const, targetId: action.targetId };
    // A target id that is not an id (a number, say) is never passed on; the caller can still leave a message.
    return HandoffDataSchema.safeParse(data).success ? data : { v: 1, kind: 'message' };
  }
  if (action?.type === 'take_message') return { v: 1, kind: 'message' };
  return { v: 1, kind: 'end' };
}

function spokenText(parts: readonly ContentPart[]): string {
  return parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
    .trim();
}

/** Binds one relay socket to one engine conversation until either side ends it. */
export function createRelaySession(
  socket: RelaySocket,
  conversation: LiveConversation,
  opts: RelaySessionOptions,
): RelaySession {
  const log = opts.log ?? quietLog;
  const maxDtmf = opts.maxDtmfPerMinute ?? defaultLimits.maxDtmfPerMinute;
  const ctx = { sessionId: conversation.sessionId, signal: conversation.signal };

  let setup: SetupMessage | undefined;
  let ended = false;
  let terminated: Promise<void> | undefined;
  let inFlight: AbortController | undefined;
  let queue: Promise<void> = Promise.resolve();
  const dtmfTimes: number[] = [];
  /** When the line the carrier is speaking should be over; the carrier does not say when it is. */
  let speakingUntil = opts.clock.now() + speechMs(conversation.openingLine ?? '');

  let speaking = Boolean(conversation.openingLine);
  let listening = false;
  /** They were asked whether they are still there, and said nothing since. */
  let askedStillThere = false;
  /** When they last said something, once a word of parting was heard: the line may be about to close (PANT-4295). */
  let partedAt: number | undefined;
  let resolveDone: (end: RelayEnd) => void = () => {};
  const done = new Promise<RelayEnd>((resolve) => {
    resolveDone = resolve;
  });

  const send = (text: string): void => {
    if (!socket.isOpen()) return;
    try {
      socket.send(text);
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'relay send failed');
    }
  };

  const emit = (event: RuntimeEvent): void => {
    try {
      opts.onEvent(event);
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'runtime event handler threw');
    }
  };

  /** Ends the session once: optional closing lines, then `end` with handoff data, then close. */
  const finish = (end: RelayEnd, closing: readonly string[] = []): void => {
    if (ended) return;
    ended = true;
    for (const text of [...waitingTurns.values(), unfinished]) if (text !== '') conversation.lastWords?.(text);
    timers.clear();
    inFlight?.abort();
    if (end.handoff) {
      closing.forEach((line, i) => {
        send(textMessage(line, { last: i === closing.length - 1, interruptible: opts.interruptible }));
      });
      send(endMessage(end.handoff));
      if (socket.isOpen()) socket.close(NORMAL_CLOSE);
    }
    emit({ type: 'ended', by: end.by });
    resolveDone(end);
  };

  /** Sends one line to be spoken and counts the time that takes: a line waits for the one before it. */
  const say = (line: string, last: boolean): void => {
    send(textMessage(line, { last, interruptible: opts.interruptible }));
    speaking = true;
    listening = false;
    speakingUntil = Math.max(speakingUntil, opts.clock.now()) + speechMs(line);
  };

  const endFromEngine = (closing: readonly string[]): void => {
    const outcome = conversation.outcome();
    const reasonCode = outcome ? `${outcome.cause}:${outcome.action.type}` : 'engine_ended';
    finish({ by: 'engine', reasonCode, handoff: handoffFor(outcome) }, closing);
  };

  const endForLimit = (reason: GuardReasonCode, verdict: 'end' | 'handoff', closing: readonly string[]): void => {
    finish(
      { by: 'engine', reasonCode: reason, handoff: { v: 1, kind: verdict === 'handoff' ? 'message' : 'end' } },
      closing,
    );
  };

  conversation.onWordsAhead?.((words) => {
    if (!ended && inFlight?.signal.aborted === false && socket.isOpen()) socket.prepare?.(words);
  });

  const waits = waitLines();
  /** What was heard and is in no turn yet: whole turns waiting for the one before, and words still being said (PANT-4295). */
  const waitingTurns = new Map<Turn, string>();
  let unfinished = '';
  const runTurn = async (turn: Turn): Promise<void> => {
    if (ended) return;
    waitingTurns.delete(turn);
    const abort = new AbortController();
    inFlight = abort;
    const lines: string[] = [];
    let engineEnded = false;
    let blank = false;
    // A slow model is not silence (PANT-2780): past the wait, the caller hears one wait line, once.
    const waiting = opts.timers.setInterval(
      () => {
        opts.timers.clearInterval(waiting);
        if (!ended && !abort.signal.aborted) say(waits.next(), true);
      },
      waits.after(conversation.waitLineAfterMs ?? opts.waitLineAfterMs ?? WAIT_LINE_AFTER_MS),
    );
    try {
      for await (const event of runTurnWithSession(conversation.handler, turn, ctx, abort.signal)) {
        if (event.type === 'reply') {
          const text = spokenText(event.reply.parts);
          if (text) lines.push(text);
          else blank = true;
        } else if (event.type === 'end') {
          engineEnded = true;
        }
      }
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'turn failed');
      // The call does not just drop (PANT-2780): the caller is told before the line closes.
      finish({ by: 'error', reasonCode: 'turn_failed', handoff: { v: 1, kind: 'end' } }, [NEVER_SILENT_LINES.failure]);
      return;
    } finally {
      opts.timers.clearInterval(waiting);
      if (inFlight === abort) inFlight = undefined;
    }
    // An interrupted turn says nothing more; the caller has moved on.
    if (ended || abort.signal.aborted) return;
    if (engineEnded || conversation.signal.aborted) {
      endFromEngine(
        lines.length > 0
          ? lines
          : [conversation.outcome()?.finalLine ?? conversation.farewell ?? NEVER_SILENT_LINES.farewell],
      );
      return;
    }
    // A reply with no words in it still answers (PANT-2780). A turn with no reply at all stays quiet: the
    // operator holds the call, or a filter took the turn.
    if (lines.length === 0 && blank) lines.push(NEVER_SILENT_LINES.empty);
    lines.forEach((line, i) => {
      say(line, i === lines.length - 1);
    });
  };

  const enqueue = (turn: Turn): void => {
    waitingTurns.set(turn, spokenText(turn.parts) ?? '');
    queue = queue.then(() => runTurn(turn));
  };

  const partyTurn = (modality: 'text' | 'dtmf', part: ContentPart & { origin: 'party' }): Turn =>
    Object.freeze({ sessionId: conversation.sessionId, contact: opts.contact, modality, parts: Object.freeze([part]) });

  const onMessage = (message: InboundMessage): void => {
    switch (message.type) {
      case 'setup':
        setup ??= message;
        return;
      case 'prompt':
        if (message.voicePrompt.trim() === '') return;
        askedStillThere = false;
        // An unfinished prompt says only that the caller is talking; a turn starts on the final one.
        unfinished = message.last ? '' : message.voicePrompt;
        if (!message.last) {
          // Quiet: the model may start on the words so far; the turn is still only the final prompt (PANT-3435).
          if (message.quiet === true) {
            conversation.anticipate?.(partyTurn('text', { type: 'text', text: message.voicePrompt, origin: 'party' }));
            return;
          }
          if (!listening) emit({ type: 'speech', speaker: 'caller' });
          listening = true;
          speaking = false;
          conversation.noteActivity?.();
          return;
        }
        // The caller has had their say, so the line before it is over, however long it was guessed to be.
        speaking = false;
        listening = false;
        speakingUntil = opts.clock.now();
        if (partedAt !== undefined || mayBeLeaving(message.voicePrompt)) partedAt = speakingUntil;
        enqueue(partyTurn('text', { type: 'text', text: message.voicePrompt, origin: 'party' }));
        return;
      case 'dtmf': {
        const now = opts.clock.now();
        while (dtmfTimes.length > 0 && (dtmfTimes[0] as number) <= now - DTMF_WINDOW_MS) dtmfTimes.shift();
        dtmfTimes.push(now);
        if (dtmfTimes.length > maxDtmf) {
          endForLimit('limit_dtmf', 'end', [DTMF_LIMIT_LINE]);
          return;
        }
        enqueue(partyTurn('dtmf', { type: 'dtmf', digits: message.digit, origin: 'party' }));
        return;
      }
      case 'interrupt':
        inFlight?.abort();
        speakingUntil = opts.clock.now();
        speaking = false;
        listening = true;
        conversation.noteInterrupted?.(message.utteranceUntilInterrupt);
        emit({ type: 'barge_in', heardText: message.utteranceUntilInterrupt });
        return;
      case 'error':
        log.warn({ description: message.description }, 'carrier reported an error');
        return;
      case 'sound':
        // Hold music, or a voice no words were made of: they are asked once whether they are there, and not left.
        // After a goodbye it may be the start of what they still want to say; that holds the line for a while only.
        if (
          askedStillThere ||
          (partedAt !== undefined && opts.clock.now() < Math.max(partedAt, speakingUntil) + SOUND_HOLDS_MS)
        )
          conversation.noteActivity?.();
        return;
      case 'info':
        return;
    }
  };

  const timers = (() => {
    const handle = opts.timers.setInterval(() => {
      if (ended) return;
      if (opts.clock.now() < speakingUntil) conversation.noteActivity?.();
      else if (speaking) {
        speaking = false;
        emit({ type: 'speech', speaker: 'none' });
      }
      const verdict = conversation.tick();
      if (verdict && (verdict.verdict === 'end' || verdict.verdict === 'handoff')) {
        endForLimit(verdict.reason, verdict.verdict, closingWords(conversation.outcome(), conversation.farewell));
        return;
      }
      const quiet = conversation.quietLine?.();
      if (quiet !== undefined) {
        askedStillThere = true;
        say(quiet, true);
      }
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

  socket.onMessage((text) => {
    if (ended) return;
    const decoded = decodeInbound(text);
    if (decoded.ok) onMessage(decoded.message);
    else if (decoded.reason === 'unknown_type') log.warn({ messageType: decoded.messageType }, 'relay message ignored');
    else log.warn({ reason: decoded.reason }, 'relay message rejected');
  });

  socket.onClose((broke) => {
    finish(
      broke === true ? { by: 'error', reasonCode: 'speech_failed' } : { by: 'caller', reasonCode: 'caller_hung_up' },
    );
  });

  conversation.signal.addEventListener(
    'abort',
    () => {
      // After the turn that ended it, if any, so its closing line goes first.
      queue = queue.then(() => {
        if (ended) return;
        // Ended outside a turn and a tick: the line to close with is in the outcome.
        endFromEngine(closingWords(conversation.outcome(), conversation.farewell));
      });
    },
    { once: true },
  );

  const mustBeLive = (): void => {
    if (ended || !socket.isOpen()) throw new Error('the relay session has ended');
  };

  return {
    sessionId: conversation.sessionId,
    done,
    setup: () => setup,
    terminate(reasonCode, terminateOpts) {
      terminated ??= (async () => {
        const closing = terminateOpts?.speak ? [terminateOpts.speak] : [];
        finish({ by: 'engine', reasonCode, handoff: { v: 1, kind: 'end' } }, closing);
      })();
      return terminated;
    },
    speak(text) {
      mustBeLive();
      say(text, true);
    },
    handOff(targetId, handOffOpts) {
      mustBeLive();
      const handoff = HandoffDataSchema.parse({ v: 1, kind: 'forward', targetId });
      const closing = handOffOpts?.speak ? [handOffOpts.speak] : [];
      finish({ by: 'engine', reasonCode: OPERATOR_FORWARD, handoff }, closing);
    },
  };
}
