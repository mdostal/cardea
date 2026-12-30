// A scripted `ConversationHost` with no engine (s1-contracts), so the phone,
// voice runtime and carrier stories can test their code before the real host
// exists (s1-console-channel). Test-only: `src/` never imports it.
import type { ContactRef, ConversationOutcome, GuardVerdict, ReplyEvent } from '@cardea/conversation';
import type { PhoneEnds } from '../../src/contracts/caller-number.js';
import type {
  CallOutcome,
  ConversationHost,
  EndHow,
  LiveConversation,
  NumberCheck,
} from '../../src/contracts/index.js';

/** What the stub conversation does. */
export interface StubScript {
  /** One reply per turn, in order; a turn past the end gets no reply. */
  replies: readonly string[];
  /** Set after the last scripted reply; the stub then emits `end` and aborts its signal. */
  outcome?: ConversationOutcome;
  /** Returned by every `tick()` call. */
  tick?: GuardVerdict;
  /** Maps `finish(how)` to a call outcome; the default is `ended` why `completed`. */
  finish?: (how: EndHow, outcome: ConversationOutcome | undefined) => CallOutcome;
}

/** A begun conversation as the stub saw it. */
export interface StubSession {
  init: {
    channelSessionRef: string;
    contact: ContactRef;
    mode?: 'screen' | 'message_only';
    numberCheck?: NumberCheck;
    listedName?: string;
    ends?: PhoneEnds;
  };
  turns: string[];
  finished: EndHow[];
}

/** A `ConversationHost` over scripted conversations, with what each session saw. */
export function createStubHost(script: StubScript): ConversationHost & { readonly sessions: readonly StubSession[] } {
  const sessions: StubSession[] = [];
  return {
    sessions,
    async begin(init) {
      const session: StubSession = { init, turns: [], finished: [] };
      sessions.push(session);
      const sessionId = `stub-${sessions.length}`;
      const abort = new AbortController();
      let next = 0;
      let outcome: ConversationOutcome | undefined;
      const conversation: LiveConversation = {
        sessionId,
        signal: abort.signal,
        async *handler(turn, signal): AsyncIterable<ReplyEvent> {
          if (signal.aborted || abort.signal.aborted) return;
          session.turns.push(turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''));
          const text = script.replies[next++];
          if (text === undefined) return;
          yield { type: 'reply', reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] } };
          if (next === script.replies.length && script.outcome) {
            outcome = script.outcome;
            yield { type: 'end', sessionId, reason: `action:${outcome.action.type}` };
            abort.abort();
          }
        },
        tick: () => script.tick,
        outcome: () => outcome,
        async finish(how) {
          session.finished.push(how);
          abort.abort();
          return script.finish ? script.finish(how, outcome) : { kind: 'ended', why: 'completed' };
        },
      };
      return conversation;
    },
  };
}
