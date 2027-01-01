// The engine-backed `ConversationHost` (s1-call-outcomes). It starts one
// engine conversation per channel session, gives the engine a read-only view
// of the receptionist's memory with the caller's card as its memory key, or
// `last_call` for a caller who has no card yet, and
// finishes each call through `finishCall`, once. Writes happen only in
// `finish`, after the call; the turn path writes nothing (B5.26).
//
// s1-console-channel builds on this host (its composition root wraps it with
// `composeEvents`); it adds channels, not post-call behaviour.
import {
  type ContactRef,
  type ConversationConfig,
  createConversation,
  createRealtimeGovernor,
  type ExchangedLine,
  type GuardVerdict,
  type OutputGuardOptions,
  type RealtimeCostMapping,
  type RealtimeGovernor,
  type RealtimeGovernorConfig,
  type RealtimeVerdict,
  type ReplyEvent,
  type ThoughtRecord,
  type Turn,
} from '@cardea/conversation';
import type { CallOutcome, ConversationHost, EndHow, LiveConversation } from '../contracts/index.js';
import { ABOUT_CALLER } from '../screening/memory-items.js';
import { CARD_KEY, type CallerCard, filterCardByReceptionist, readCard, renderCard } from './card.js';
import { type FinishDeps, finishCall } from './finish.js';
import type { MemoryCapability } from './memory-seam.js';
import { LAST_CALL_KEY } from './memory-writer.js';

export interface CallHostDeps {
  /** The engine configuration, without memory: the host supplies a read-only view. */
  engine: Omit<ConversationConfig, 'memory' | 'memoryKeys' | 'memoryLabels'>;
  /** The conversations tell of the first sentence while the rest is written (`LiveConversation.onWordsAhead`, PANT-4120). */
  wordsAhead?: boolean;
  /** The receptionist's memory. Only `finish` writes to it. */
  memory?: MemoryCapability;
  /** The receptionist id, used to filter install memory when `callers.shared_memory` is off. */
  receptionistId?: string;
  /** Returns whether `callers.shared_memory` is enabled (default true per D58). */
  sharedMemory?: () => Promise<boolean>;
  finish: Omit<FinishDeps, 'memory'>;
  newSessionId: () => string;
  /**
   * Set for a speech-to-speech runtime (PANT-2921): the session runs on a realtime governor built from
   * the same engine configuration, and no turn-loop model is called. `instructions` are what the
   * runtime's model is set up with; `wrap` lets the host listen in on the governor. `checkReply` and
   * `noteSaid` are the screening's own hold on the streamed reply and its count of what was asked
   * (PANT-3009); the engine's `progressNotice` reaches the runtime through the governor's `notice()`.
   */
  realtime?: {
    costMapping: RealtimeCostMapping;
    guard: Omit<OutputGuardOptions, 'lines'>;
    instructions: string;
    wrap?(governor: RealtimeGovernor): RealtimeGovernor;
    checkReply?: RealtimeGovernorConfig['checkReply'];
    noteSaid?: RealtimeGovernorConfig['noteSaid'];
  };
}

/** A turn that gets no reply from here: an operator answers it. */
const NO_REPLY: AsyncIterable<ReplyEvent> = Object.freeze({
  [Symbol.asyncIterator]: () => ({
    next: async (): Promise<IteratorResult<ReplyEvent>> => ({ done: true, value: undefined }),
  }),
});

/** A realtime answer as the turn loop's verdict: only a close says anything to the channel. */
const asGuardVerdict = (verdict: RealtimeVerdict): GuardVerdict | undefined =>
  verdict.verdict === 'end' || verdict.verdict === 'handoff'
    ? { verdict: verdict.verdict, reason: verdict.reason }
    : undefined;

/** The engine's counts that make up a conversation's usage (PANT-2889). */
const usageOf = (view: Pick<RealtimeGovernor, 'state'>, operatorChars: number) => {
  const { inputTokens, outputTokens } = view.state().counters;
  return { inputTokens, outputTokens, operatorChars };
};

/** The characters of an operator's line among the lines exchanged while a person answers. */
const operatorCharsOf = (line: ExchangedLine): number => ('said' in line ? line.said.length : 0);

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

/**
 * What finishing waits for (PANT-2904): the brain's thoughts, only when the call had some. None can
 * start once the conversation is over, so a call without a brain, or whose brain was never asked,
 * finishes exactly as it did before there was one: no wait, no timer, no extra step.
 */
export function thoughtsToSettle(view: {
  thoughts?(): readonly ThoughtRecord[];
  settled?(): Promise<readonly ThoughtRecord[]>;
}): { thoughts?: () => Promise<readonly ThoughtRecord[]> } {
  const { settled } = view;
  if (settled === undefined || (view.thoughts?.().length ?? 0) === 0) return {};
  return { thoughts: () => settled() };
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
  const finishWith = (
    how: EndHow,
    session: { sessionId: string; contact: ContactRef },
    view: Pick<RealtimeGovernor, 'outcome' | 'state' | 'end'> & {
      thoughts?(): readonly ThoughtRecord[];
      settled?(): Promise<readonly ThoughtRecord[]>;
    },
  ): Promise<CallOutcome> => {
    if (!view.outcome() && how.by === 'caller_hung_up') view.end('caller_ended');
    return finishCall(
      {
        ...deps.finish,
        messageOnly: deps.engine.allowedTargets.length === 0,
        ...(memory ? { memory } : {}),
        ...(receptionistId !== undefined ? { receptionistId } : {}),
      },
      {
        sessionId: session.sessionId,
        contact: session.contact,
        outcome: () => view.outcome(),
        state: () => view.state(),
        // A live channel that took a message after its forward failed hands it over here.
        messageAfterForward: () => (how.by === 'forward_result' ? how.messageAfter : undefined),
        // The brain's thoughts the caller did not get an answer to (PANT-2904), once each has settled.
        ...thoughtsToSettle(view),
      },
      how,
    );
  };

  /** A speech-to-speech session: the governor is the engine, and nothing here calls a model. */
  const beginRealtime = (init: { contact: ContactRef }, realtime: NonNullable<CallHostDeps['realtime']>) => {
    const { engine } = deps;
    const startedAt = engine.clock.now();
    if (engine.monitor === undefined) throw new Error('a realtime conversation needs a monitor');
    const built = createRealtimeGovernor(
      {
        limits: engine.limits,
        clock: engine.clock,
        allowedTargets: engine.allowedTargets,
        ...(engine.allowedOptions ? { allowedOptions: engine.allowedOptions } : {}),
        ...(engine.onBookingReschedule ? { onBookingReschedule: engine.onBookingReschedule } : {}),
        ...(engine.onSelect ? { onSelect: engine.onSelect } : {}),
        ...(engine.resolveOption ? { resolveOption: engine.resolveOption } : {}),
        ...(engine.onInvalidSelect ? { onInvalidSelect: engine.onInvalidSelect } : {}),
        ...(engine.onSendLink ? { onSendLink: engine.onSendLink } : {}),
        ...(engine.gate ? { gate: engine.gate } : {}),
        ...(engine.factKeys ? { factKeys: engine.factKeys } : {}),
        ...(engine.acceptFact ? { acceptFact: engine.acceptFact } : {}),
        ...(engine.heardFacts ? { heardFacts: engine.heardFacts } : {}),
        ...(engine.askBeforeForward ? { askBeforeForward: engine.askBeforeForward } : {}),
        ...(engine.askBeforeMessage ? { askBeforeMessage: engine.askBeforeMessage } : {}),
        ...(engine.onLeaving ? { onLeaving: engine.onLeaving } : {}),
        ...(engine.progressNotice ? { progressNotice: engine.progressNotice } : {}),
        ...(realtime.checkReply ? { checkReply: realtime.checkReply } : {}),
        ...(realtime.noteSaid ? { noteSaid: realtime.noteSaid } : {}),
        ...(engine.context ? { context: engine.context } : {}),
        ...(engine.onSignal ? { onSignal: engine.onSignal } : {}),
        scriptedLines: engine.scriptedLines,
        ...(engine.quiet ? { quiet: engine.quiet } : {}),
        guard: realtime.guard,
        monitor: engine.monitor,
        costMapping: realtime.costMapping,
      },
      { sessionId: deps.newSessionId(), contact: init.contact },
    );
    const governor = realtime.wrap?.(built) ?? built;
    // The governor counted the call length from its own start, which is no earlier than this.
    const endsAt = startedAt + engine.limits.maxDurationMs;
    let finished: Promise<CallOutcome> | undefined;
    let operatorChars = 0;
    // The handler takes the caller's turns while an operator holds the call (Live is closed then):
    // they count for the limits and the monitor, and no model is called.
    const handler = (turn: Turn): AsyncIterable<ReplyEvent> => {
      if (!governor.signal.aborted) governor.observe({ type: 'heard', turn });
      return NO_REPLY;
    };
    return Object.freeze({
      sessionId: governor.sessionId,
      handler,
      signal: governor.signal,
      // The runtime polls the governor itself; a second poll here would count silence twice.
      tick: () => undefined,
      outcome: () => governor.outcome(),
      // The runtime tells the governor what was heard of an interrupted reply.
      noteInterrupted: () => {},
      noteActivity: () => void governor.observe({ type: 'activity' }),
      hold: (held: boolean) => {
        deps.finish.heldByOperator?.(held);
        governor.hold(held);
      },
      endsAt: () => endsAt,
      noteExchange: (line: ExchangedLine) => {
        operatorChars += operatorCharsOf(line);
        return asGuardVerdict(
          'said' in line
            ? governor.observe({ type: 'said', line: line.said })
            : governor.observe({ type: 'heard', turn: line.party }),
        );
      },
      realtime: governor,
      realtimeInstructions: realtime.instructions,
      usage: () => usageOf(governor, operatorChars),
      finish(how: EndHow) {
        finished ??= finishWith(how, { sessionId: governor.sessionId, contact: init.contact }, governor);
        return finished;
      },
    });
  };

  return {
    async begin(init): Promise<LiveConversation> {
      if (deps.realtime !== undefined) return beginRealtime(init, deps.realtime);
      // Read before the engine starts its own clock, so the limit is never later than this says.
      const endsAt = deps.engine.clock.now() + deps.engine.limits.maxDurationMs;
      let wordsAhead: (words: string) => void = () => {};
      const conversation = await createConversation(
        {
          ...deps.engine,
          ...(deps.wordsAhead === true ? { onWordsAhead: (words: string) => wordsAhead(words) } : {}),
          ...startWith(init.contact),
        },
        { sessionId: deps.newSessionId(), contact: init.contact },
      );
      let finished: Promise<CallOutcome> | undefined;
      let operatorChars = 0;
      return Object.freeze({
        sessionId: conversation.sessionId,
        handler: conversation.handler,
        settledThoughts: conversation.settled,
        signal: conversation.signal,
        tick: () => conversation.tick(),
        quietLine: () => conversation.quietLine(),
        outcome: () => conversation.outcome(),
        facts: () => conversation.state().facts,
        noteInterrupted: (heardText: string) => conversation.noteInterrupted(heardText),
        noteActivity: () => conversation.noteActivity(),
        anticipate: (turn: Turn) => conversation.anticipate(turn),
        onWordsAhead: (cb: (words: string) => void) => {
          wordsAhead = cb;
        },
        hold: (held: boolean) => {
          deps.finish.heldByOperator?.(held);
          conversation.hold(held);
        },
        endsAt: () => endsAt,
        noteExchange: (line: ExchangedLine) => {
          operatorChars += operatorCharsOf(line);
          return conversation.noteExchange(line);
        },
        aside: (turn: Turn, notice: string, signal: AbortSignal) => conversation.aside(turn, notice, signal),
        usage: () => usageOf(conversation, operatorChars),
        finish(how: EndHow) {
          finished ??= finishWith(how, { sessionId: conversation.sessionId, contact: init.contact }, conversation);
          return finished;
        },
      });
    },
  };
}
