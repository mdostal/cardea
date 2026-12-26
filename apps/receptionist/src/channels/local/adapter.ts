// channel.local (ui-talk-page): a text channel of kind `message` that runs the
// console session driven by calls instead of a terminal, for the talk page.
// `start` begins a session on the same host as every channel, `say` hands the
// session one caller line and waits for that turn's replies, `end` hangs up.
// The operator plays the caller, so the typed text is a party turn with no
// extra trust and the contact's assurance is `claimed`. A forward is simulated
// as on the console. At most two sessions run per receptionist, and a session
// with no input for five minutes ends through the host's silence limit.

import { type ContactRef, type ConversationLimits, firstNumberLimits } from '@cardea/conversation';
import type { TriedAssistant } from '../../contracts/channel.js';
import {
  type CallOutcome,
  type ConversationHost,
  deriveContactId,
  type LiveConversation,
  type MessageKindChannel,
} from '../../contracts/index.js';
import { type ConsoleTimers, runConsoleSession } from '../console/session.js';

export const LOCAL_CHANNEL_ID = 'channel.local';

/** How many local sessions one receptionist runs at once. */
export const LOCAL_MAX_SESSIONS = 2;

/** No input for this long ends a local session through the silence limit. */
export const LOCAL_IDLE_MS = 5 * 60 * 1000;

/** A typed test runs longer than a call: the whole session may last this long. */
export const LOCAL_MAX_DURATION_MS = 20 * 60 * 1000;

/**
 * The host limits for a local session: the first-number limits every channel runs with, except that
 * five minutes of no input ends it (typing is slower than talking) and the session may run twenty minutes.
 */
export const LOCAL_TALK_LIMITS: Readonly<ConversationLimits> = Object.freeze({
  ...firstNumberLimits,
  maxSilenceMs: LOCAL_IDLE_MS,
  maxDurationMs: LOCAL_MAX_DURATION_MS,
});

/** The fixed refusal for a third session. */
export const LOCAL_SESSION_LIMIT_MESSAGE =
  'two test conversations are already open for this receptionist; end one before starting another';

const RECEPTIONIST_PREFIX = 'receptionist: ';

/** A local talk failure; the message names the fix and never holds caller text. */
export class LocalTalkError extends Error {
  override readonly name = 'LocalTalkError';
}

/** The local contact for a caller label: opaque id, `claimed` assurance. */
export function localContact(salt: string, callerLabel: string): ContactRef {
  return Object.freeze({ contactId: deriveContactId(salt, 'local', callerLabel.trim()), assurance: 'claimed' });
}

export interface LocalTurnResult {
  /** What the receptionist said in reply, in order; model text, so untrusted. */
  replies: string[];
  /** Set once the session has ended. */
  outcome?: CallOutcome;
}

export interface LocalChannelOptions {
  /** The receptionist's contact-id salt. */
  salt: string;
  /** Interval timers for the once-a-second tick; tests pass fake ones. */
  timers: ConsoleTimers;
  mode?: 'screen' | 'message_only';
  maxSessions?: number;
}

export interface LocalChannel extends MessageKindChannel {
  /** Begins a session on `host`; refused with a fixed message when the receptionist already runs the maximum. */
  start(
    host: ConversationHost,
    callerLabel: string,
    interview?: string,
    trying?: TriedAssistant,
  ): Promise<{ sessionId: string; openingLine?: string }>;
  /** Gives the session one caller line and resolves with the replies of that turn. */
  say(sessionId: string, text: string): Promise<LocalTurnResult>;
  /** Hangs up, or returns the outcome of a session that already ended. */
  end(sessionId: string): Promise<CallOutcome>;
  /** Whether `sessionId` is a session of this channel, open or recently ended. */
  has(sessionId: string): boolean;
  /** How many sessions are open. */
  open(): number;
}

/** Caller lines pushed by `say`; `pulled` fires each time the console session asks for the next line. */
function lineQueue(pulled: () => void) {
  const pending: string[] = [];
  let waiter: ((result: IteratorResult<string>) => void) | undefined;
  let closed = false;
  const iterator: AsyncIterator<string> = {
    next() {
      const line = pending.shift();
      if (line !== undefined) return Promise.resolve({ value: line, done: false });
      pulled();
      if (closed) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve) => {
        waiter = resolve;
      });
    },
    return() {
      closed = true;
      return Promise.resolve({ value: undefined, done: true });
    },
  };
  return {
    lines: { [Symbol.asyncIterator]: () => iterator } as AsyncIterable<string>,
    push(line: string) {
      const resolve = waiter;
      waiter = undefined;
      if (resolve) resolve({ value: line, done: false });
      else pending.push(line);
    },
    close() {
      closed = true;
      const resolve = waiter;
      waiter = undefined;
      resolve?.({ value: undefined, done: true });
    },
  };
}

interface Session {
  replies: string[];
  /** The `say` in flight, settled with that turn's replies. */
  turn?: { resolve(result: LocalTurnResult): void; reject(error: Error): void };
  push(line: string): void;
  close(): void;
  done: Promise<CallOutcome>;
  outcome?: CallOutcome;
}

/** How many ended sessions keep their outcome for a late `end`. */
const ENDED_KEPT = 16;

export function createLocalChannel(opts: LocalChannelOptions): LocalChannel {
  const max = opts.maxSessions ?? LOCAL_MAX_SESSIONS;
  const open = new Map<string, Session>();
  const ended = new Map<string, CallOutcome>();
  const stop = new AbortController();

  const remember = (sessionId: string, outcome: CallOutcome): void => {
    ended.set(sessionId, outcome);
    for (const key of ended.keys()) {
      if (ended.size <= ENDED_KEPT) break;
      ended.delete(key);
    }
  };

  const settle = (session: Session, outcome?: CallOutcome): void => {
    const turn = session.turn;
    session.turn = undefined;
    const replies = session.replies;
    session.replies = [];
    turn?.resolve(outcome ? { replies, outcome } : { replies });
  };

  return {
    traits: Object.freeze({ kind: 'message', features: Object.freeze(['text'] as const) }),

    // The talk service starts sessions through `start`; a channel run has nothing more to do.
    async run() {},

    async start(host, callerLabel, interview, trying) {
      if (open.size >= max) throw new LocalTalkError(LOCAL_SESSION_LIMIT_MESSAGE);
      const label = callerLabel.trim() || 'local';
      const contact = localContact(opts.salt, label);
      const live: LiveConversation = await host.begin({
        channelSessionRef: `local:${open.size + ended.size + 1}`,
        contact,
        mode: opts.mode ?? 'screen',
        ...(interview === undefined ? {} : { intake: interview }),
        ...(trying === undefined ? {} : { trying }),
      });
      if (open.size >= max) {
        // Another start won the race; hang this one up before it takes a turn.
        await live.finish({ by: 'caller_hung_up' });
        throw new LocalTalkError(LOCAL_SESSION_LIMIT_MESSAGE);
      }
      let openingLine: string | undefined;
      const session: Session = {
        replies: [],
        push: () => {},
        close: () => {},
        done: Promise.resolve({ kind: 'ended', why: 'caller_hung_up' }),
      };
      // The console session asks for the next line once the previous turn is through: that is when `say` resolves.
      const queue = lineQueue(() => settle(session));
      session.push = queue.push;
      session.close = queue.close;
      let greeting = live.openingLine !== undefined;
      session.done = runConsoleSession(live, contact, {
        lines: queue.lines,
        write(line) {
          const text = line.startsWith(RECEPTIONIST_PREFIX) ? line.slice(RECEPTIONIST_PREFIX.length) : line;
          // The session prints the greeting first, before it asks for a line.
          if (greeting) openingLine = text;
          else session.replies.push(text);
          greeting = false;
        },
        timers: opts.timers,
        signal: stop.signal,
      }).then(
        (outcome) => {
          session.outcome = outcome;
          open.delete(live.sessionId);
          remember(live.sessionId, outcome);
          settle(session, outcome);
          return outcome;
        },
        (error: unknown) => {
          open.delete(live.sessionId);
          const turn = session.turn;
          session.turn = undefined;
          turn?.reject(new LocalTalkError('the test conversation failed; start a new one'));
          throw error;
        },
      );
      session.done.catch(() => {});
      open.set(live.sessionId, session);
      return openingLine === undefined ? { sessionId: live.sessionId } : { sessionId: live.sessionId, openingLine };
    },

    async say(sessionId, text) {
      const session = open.get(sessionId);
      if (!session) {
        const outcome = ended.get(sessionId);
        if (outcome) return { replies: [], outcome };
        throw new LocalTalkError('no open talk session with that id; start one with talk.start');
      }
      if (session.turn) throw new LocalTalkError('the receptionist is still answering; wait for the reply');
      const line = text.trim();
      if (line.length === 0) throw new LocalTalkError('text is empty; type what the caller says');
      const result = new Promise<LocalTurnResult>((resolve, reject) => {
        session.turn = { resolve, reject };
      });
      session.push(line);
      return result;
    },

    async end(sessionId) {
      const session = open.get(sessionId);
      if (!session) {
        const outcome = ended.get(sessionId);
        if (outcome) return outcome;
        throw new LocalTalkError('no open talk session with that id; start one with talk.start');
      }
      session.close();
      return session.done;
    },

    has: (sessionId) => open.has(sessionId) || ended.has(sessionId),
    open: () => open.size,

    async dispose() {
      stop.abort();
      await Promise.allSettled([...open.values()].map((s) => s.done));
    },
  };
}
