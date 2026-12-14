// The engine-backed `ConversationHost` (s1-call-outcomes). It starts one
// engine conversation per channel session, gives the engine a read-only view
// of the receptionist's memory with `last_call` as its memory key, and
// finishes each call through `finishCall`, once. Writes happen only in
// `finish`, after the call; the turn path writes nothing (B5.26).
//
// s1-console-channel builds on this host (its composition root wraps it with
// `composeEvents`); it adds channels, not post-call behaviour.
import { type ContactRef, type ConversationConfig, createConversation, type ExchangedLine } from '@cardea/conversation';
import type { CallOutcome, ConversationHost, EndHow, LiveConversation } from '../contracts/index.js';
import { ABOUT_CALLER } from '../screening/memory-items.js';
import { type FinishDeps, finishCall } from './finish.js';
import type { MemoryCapability } from './memory-seam.js';
import { LAST_CALL_KEY } from './memory-writer.js';

export interface CallHostDeps {
  /** The engine configuration, without memory: the host supplies a read-only view. */
  engine: Omit<ConversationConfig, 'memory' | 'memoryKeys' | 'memoryLabels'>;
  /** The receptionist's memory. Only `finish` writes to it. */
  memory?: MemoryCapability;
  finish: Omit<FinishDeps, 'memory'>;
  newSessionId: () => string;
}

/** The note of the last call reaches the model under the name the fixed rules give it. */
const MEMORY_LABELS = Object.freeze({ [LAST_CALL_KEY]: ABOUT_CALLER });

export function createCallHost(deps: CallHostDeps): ConversationHost {
  const { memory } = deps;
  // The engine gets `get` only, so nothing on the model-facing path can write.
  const readOnly = memory
    ? Object.freeze({ get: (key: string, opts: { contact: ContactRef }) => memory.get(key, opts) })
    : undefined;
  return {
    async begin(init): Promise<LiveConversation> {
      const conversation = await createConversation(
        {
          ...deps.engine,
          ...(readOnly ? { memory: readOnly, memoryKeys: [LAST_CALL_KEY], memoryLabels: MEMORY_LABELS } : {}),
        },
        { sessionId: deps.newSessionId(), contact: init.contact },
      );
      let finished: Promise<CallOutcome> | undefined;
      return Object.freeze({
        sessionId: conversation.sessionId,
        handler: conversation.handler,
        signal: conversation.signal,
        tick: () => conversation.tick(),
        outcome: () => conversation.outcome(),
        noteInterrupted: (heardText: string) => conversation.noteInterrupted(heardText),
        noteActivity: () => conversation.noteActivity(),
        noteExchange: (line: ExchangedLine) => conversation.noteExchange(line),
        finish(how: EndHow) {
          finished ??= (async () => {
            if (!conversation.outcome() && how.by === 'caller_hung_up') conversation.end('caller_ended');
            return finishCall(
              { ...deps.finish, ...(memory ? { memory } : {}) },
              {
                sessionId: conversation.sessionId,
                contact: init.contact,
                outcome: () => conversation.outcome(),
                state: () => conversation.state(),
                // A live channel that took a message after its forward failed hands it over here.
                messageAfterForward: () => (how.by === 'forward_result' ? how.messageAfter : undefined),
              },
              how,
            );
          })();
          return finished;
        },
      });
    },
  };
}
