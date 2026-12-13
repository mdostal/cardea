// channel.console (s1-console-channel): a text channel of kind `message` that
// runs one conversation in the terminal. The caller is whoever types; their
// label is a claim, so the contact's assurance is `claimed`.
//
// It keeps its own session loop (`session.ts`) rather than the text session runner
// (c4-channel-message-contract): `talk` shows the opening line, polls the limits each second and
// simulates a forward, none of which a text channel does. It still has the parts of the message
// contract, so it passes the same conformance suite: `listen` reports each typed line as a direct
// message in the one thread `console`, and `deliver` prints a line. `run` and `listen` read the
// same lines; a caller uses one or the other.
import type { ContactRef } from '@cardea/conversation';
import {
  type CallOutcome,
  type ConversationHost,
  deriveContactId,
  type InboundSink,
  type MessageChannelAdapter,
  type ThreadRef,
} from '../../contracts/index.js';
import { operatorLine, receptionistLine } from './render.js';
import { type ConsoleSessionIo, runConsoleSession } from './session.js';

export interface ConsoleChannelOptions extends Omit<ConsoleSessionIo, 'signal'> {
  /** The receptionist's contact-id salt. */
  salt: string;
  /** Who the operator is playing, e.g. `console`; it keys the contact, so memory follows the label. */
  callerLabel: string;
  mode?: 'screen' | 'message_only';
  /** The channel session reference; one per run. */
  sessionRef?: string;
}

/** The one thread of the console. */
export const CONSOLE_THREAD = 'console';
/** The console prints whatever it is given; the cap only keeps one line readable. */
export const CONSOLE_MAX_TEXT = 4000;

export interface ConsoleChannel extends MessageChannelAdapter {
  /** The outcome of the last session, once it has ended. */
  readonly outcome: CallOutcome | undefined;
}

/** The console contact for a caller label: opaque id, `claimed` assurance. */
export function consoleContact(salt: string, callerLabel: string): ContactRef {
  return Object.freeze({ contactId: deriveContactId(salt, 'console', callerLabel.trim()), assurance: 'claimed' });
}

export function createConsoleChannel(opts: ConsoleChannelOptions): ConsoleChannel {
  let outcome: CallOutcome | undefined;
  let liveSession: string | undefined;
  const contact = consoleContact(opts.salt, opts.callerLabel);
  const listening = new AbortController();
  let nextRef = 0;
  return {
    traits: Object.freeze({ kind: 'message', features: Object.freeze(['text'] as const) }),
    identity: Object.freeze({ kind: 'console', assurance: 'claimed', selfPairing: false }),
    limits: Object.freeze({ maxTextLength: CONSOLE_MAX_TEXT }),
    async listen(sink: InboundSink, signal: AbortSignal) {
      const stop = AbortSignal.any([signal, listening.signal]);
      if (stop.aborted) return;
      const iterator = opts.lines[Symbol.asyncIterator]();
      const stopped = new Promise<IteratorResult<string>>((resolve) =>
        stop.addEventListener('abort', () => resolve({ done: true, value: undefined }), { once: true }),
      );
      try {
        for (;;) {
          const next = await Promise.race([iterator.next(), stopped]);
          if (next.done || stop.aborted) break;
          const text = next.value.trim();
          if (text.length === 0) continue;
          await sink({
            type: 'message',
            thread: { id: CONSOLE_THREAD },
            author: { id: opts.callerLabel.trim() },
            text,
            messageRef: `console-${++nextRef}`,
            direct: true,
            attachments: 0,
          });
        }
      } finally {
        void Promise.resolve(iterator.return?.()).catch(() => {});
      }
    },
    async deliver(_to: ThreadRef, text: string) {
      opts.write(receptionistLine(text));
      return { messageRef: `console-out-${++nextRef}` };
    },
    get outcome() {
      return outcome;
    },
    async run(host: ConversationHost, signal: AbortSignal) {
      const live = await host.begin({
        channelSessionRef: opts.sessionRef ?? 'console',
        contact,
        mode: opts.mode ?? 'screen',
      });
      liveSession = live.sessionId;
      try {
        outcome = await runConsoleSession(live, contact, { ...opts, signal });
      } finally {
        liveSession = undefined;
      }
    },
    async send(sessionId, text) {
      if (sessionId !== liveSession) throw new Error('channel.console has no live session with this id');
      opts.write(operatorLine(text));
    },
    async dispose() {
      listening.abort();
    },
  };
}
