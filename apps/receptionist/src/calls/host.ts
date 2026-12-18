// The engine-backed `ConversationHost` (s1-call-outcomes). It starts one
// engine conversation per channel session, gives the engine a read-only view
// of the receptionist's memory with the caller's card as its memory key, or
// `last_call` for a caller who has no card yet, and
// finishes each call through `finishCall`, once. Writes happen only in
// `finish`, after the call; the turn path writes nothing (B5.26).
//
// s1-console-channel builds on this host (its composition root wraps it with
// `composeEvents`); it adds channels, not post-call behaviour.
import { type ContactRef, type ConversationConfig, createConversation, type ExchangedLine } from '@cardea/conversation';
import type { CallOutcome, ConversationHost, EndHow, LiveConversation } from '../contracts/index.js';
import { ABOUT_CALLER } from '../screening/memory-items.js';
import { CARD_KEY, type CallerCard, filterCardByReceptionist, readCard, renderCard } from './card.js';
import { type FinishDeps, finishCall } from './finish.js';
import type { MemoryCapability } from './memory-seam.js';
import { LAST_CALL_KEY } from './memory-writer.js';

export interface CallHostDeps {
  /** The engine configuration, without memory: the host supplies a read-only view. */
  engine: Omit<ConversationConfig, 'memory' | 'memoryKeys' | 'memoryLabels'>;
  /** The receptionist's memory. Only `finish` writes to it. */
  memory?: MemoryCapability;
  /** The receptionist id, used to filter install memory when `callers.shared_memory` is off. */
  receptionistId?: string;
  /** Returns whether `callers.shared_memory` is enabled (default true per D58). */
  sharedMemory?: () => Promise<boolean>;
  finish: Omit<FinishDeps, 'memory'>;
  newSessionId: () => string;
}

/** The card and the note of the last call reach the model under the name the fixed rules give them. */
const MEMORY_LABELS = Object.freeze({ [CARD_KEY]: ABOUT_CALLER, [LAST_CALL_KEY]: ABOUT_CALLER });

/**
 * The caller's card as this receptionist may see it: the install's card, or the receptionist's own when
 * the install has none, without the lines of other receptionists when `callers.shared_memory` is off.
 * The memory adapter hands out nothing for a caller nobody vouched for.
 */
export async function readVisibleCard(
  memory: MemoryCapability,
  contact: ContactRef,
  opts: Pick<CallHostDeps, 'receptionistId' | 'sharedMemory'>,
): Promise<CallerCard> {
  const shared = opts.sharedMemory === undefined ? true : await opts.sharedMemory();
  const rawCard =
    (await memory.get(CARD_KEY, { contact, scope: 'install' })) ??
    (shared ? await memory.get(CARD_KEY, { contact }) : undefined);
  const parsed = readCard(rawCard) ?? { v: 1, lines: [] };
  return !shared && opts.receptionistId !== undefined ? filterCardByReceptionist(parsed, opts.receptionistId) : parsed;
}

export function createCallHost(deps: CallHostDeps): ConversationHost {
  const { memory, receptionistId, sharedMemory } = deps;
  // The engine gets `get` only, so nothing on the model-facing path can write.
  // One view per conversation: the card as text, or `last_call` when there is no card.
  const startWith = (contact: ContactRef): Pick<ConversationConfig, 'memory' | 'memoryKeys' | 'memoryLabels'> => {
    if (memory === undefined) return {};
    let card = '';
    return {
      memoryKeys: [CARD_KEY, LAST_CALL_KEY],
      memoryLabels: MEMORY_LABELS,
      memory: Object.freeze({
        async get(key: string, opts: { contact: ContactRef }) {
          if (opts.contact.contactId !== contact.contactId) return undefined;
          const shared = sharedMemory === undefined ? true : await sharedMemory();
          const sourceFilter = !shared && receptionistId !== undefined ? { sourceReceptionistId: receptionistId } : {};
          if (key === LAST_CALL_KEY) {
            if (card !== '') return undefined;
            const fromInstall = await memory.get(key, { ...opts, scope: 'install', ...sourceFilter });
            if (fromInstall !== undefined) return fromInstall;
            return shared ? memory.get(key, opts) : undefined;
          }
          const visible = await readVisibleCard(memory, opts.contact, { receptionistId, sharedMemory });
          card = renderCard(visible);
          return card === '' ? undefined : card;
        },
      }),
    };
  };
  return {
    async begin(init): Promise<LiveConversation> {
      const conversation = await createConversation(
        { ...deps.engine, ...startWith(init.contact) },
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
              {
                ...deps.finish,
                messageOnly: deps.engine.allowedTargets.length === 0,
                ...(memory ? { memory } : {}),
                ...(receptionistId !== undefined ? { receptionistId } : {}),
              },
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
