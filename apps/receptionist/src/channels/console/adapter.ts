// channel.console (s1-console-channel): a text channel of kind `message` that
// runs one conversation in the terminal. The caller is whoever types; their
// label is a claim, so the contact's assurance is `claimed`.
import type { ContactRef } from '@cardea/conversation';
import {
  type CallOutcome,
  type ConversationHost,
  deriveContactId,
  type MessageChannelAdapter,
} from '../../contracts/index.js';
import { operatorLine } from './render.js';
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
  return {
    traits: Object.freeze({ kind: 'message', features: Object.freeze(['text'] as const) }),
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
    async dispose() {},
  };
}
