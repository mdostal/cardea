// The conversation host (s1-console-channel, D34): the one place a channel
// session becomes an engine conversation. Every channel and voice runtime
// calls it, so the console, phone and local voice paths share one set of
// limits, one gate and one guard. It holds no channel code: a channel reads
// and writes its own medium and hands the host turns and an `EndHow`.
import {
  type Clock,
  type ContactRef,
  type ConversationLimits,
  type ConversationMemory,
  type ConversationMonitor,
  type ConversationOutcome,
  createConversation,
  type DecisionAction,
  type LlmAdapter,
  type OutputGuard,
  type ScriptedLines,
} from '@cardea/conversation';
import type {
  CallOutcome,
  ConversationHost,
  EndHow,
  LiveConversation,
  MessageRecord,
  OutcomeSink,
  ScreeningConfig,
} from '../contracts/index.js';
import { createScreeningPolicy, type ScreeningPolicyHandle } from '../screening/index.js';

export type HostMode = 'screen' | 'message_only';

/** What a guard or monitor factory knows about the session it serves. */
export interface HostSessionInfo {
  sessionId: string;
  contact: ContactRef;
  mode: HostMode;
}

/** Everything the host needs; each session reads the config and builds its policy afresh. */
export interface ConversationHostDeps {
  /** The receptionist's screening config. Forward targets may carry numbers; the host reads only ids and labels. */
  loadConfig(): Promise<ScreeningConfig>;
  llm(): Promise<LlmAdapter>;
  /** Builds the screening policy from a config; defaults to `createScreeningPolicy`. */
  policy?: (config: ScreeningConfig) => ScreeningPolicyHandle;
  memory?: { store: ConversationMemory; keys: readonly string[] };
  clock: Clock;
  newId(): string;
  outcomeSink: OutcomeSink;
  guardFactory(info: HostSessionInfo): OutputGuard;
  monitorFactory?(info: HostSessionInfo): ConversationMonitor | undefined;
  limits: ConversationLimits;
}

/**
 * A `LiveConversation` with what a channel shows around the engine's replies:
 * the opening line, and a target's label for a simulated forward.
 */
export interface HostedConversation extends LiveConversation {
  readonly contact: ContactRef;
  readonly mode: HostMode;
  readonly openingLine: string;
  targetLabel(targetId: string): string | undefined;
}

export interface HostedConversationHost extends ConversationHost {
  begin(init: { channelSessionRef: string; contact: ContactRef; mode?: HostMode }): Promise<HostedConversation>;
}

/** The engine's fixed lines, built from the operator's closing lines; none of them is model-written. */
export function hostScriptedLines(config: ScreeningConfig): ScriptedLines {
  return Object.freeze({
    apology: 'Sorry, I did not catch that. Could you say it again?',
    limit: config.closingLines.limit,
    refusal: 'I cannot help with that, but I can take a message.',
    handoff: `I am having trouble right now, so I will take a message for ${config.receptionistName}.`,
  });
}

/**
 * A guard that lets every reply through. The engine's limits still hold; the
 * real guard arrives with s1-safety-minimum. It is refused for anything but
 * tests and the `talk` console, so it can never sit on a live call.
 */
export function unsafeDevGuard(purpose: 'test' | 'talk'): OutputGuard {
  if (purpose !== 'test' && purpose !== 'talk') {
    throw new Error('unsafeDevGuard is for tests and `cardea talk` only; a live channel needs the safety guard');
  }
  return () => ({ verdict: 'allow', reason: 'policy_violation' });
}

export function createConversationHost(deps: ConversationHostDeps): HostedConversationHost {
  const makePolicy = deps.policy ?? createScreeningPolicy;

  return {
    async begin({ channelSessionRef, contact, mode = 'screen' }) {
      if (channelSessionRef.length === 0) throw new TypeError('a channel session needs a reference');
      const config = await deps.loadConfig();
      const labels = new Map(config.forwardTargets.map((t) => [t.id, t.label]));
      // Message-only offers no forward at all: the rules are the no-target variant and the gate knows no target.
      const effective: ScreeningConfig =
        mode === 'message_only' ? Object.freeze({ ...config, forwardTargets: Object.freeze([]) }) : config;
      const policy = makePolicy(effective);
      const sessionId = deps.newId();
      const info: HostSessionInfo = Object.freeze({ sessionId, contact, mode });
      const monitor = deps.monitorFactory?.(info);

      const conversation = await createConversation(
        {
          rules: policy.rules(),
          limits: deps.limits,
          llm: await deps.llm(),
          guard: deps.guardFactory(info),
          clock: deps.clock,
          allowedTargets: effective.forwardTargets.map(({ id, label }) => ({ id, label })),
          gate: policy.gate,
          ...(monitor ? { monitor } : {}),
          ...(deps.memory ? { memory: deps.memory.store, memoryKeys: deps.memory.keys } : {}),
          scriptedLines: hostScriptedLines(config),
          protectedTexts: [policy.rules().text],
        },
        { sessionId, contact },
      );

      let finished: Promise<CallOutcome> | undefined;
      const finish = (how: EndHow): Promise<CallOutcome> => {
        finished ??= (async () => {
          // A channel that ends before the engine did means the caller left; after, the engine's outcome stands.
          const engine = conversation.outcome() ?? conversation.end('caller_ended');
          const facts = policy.sanitiseFacts(conversation.state().facts);
          const mapped = toCallOutcome(engine, how, mode, deps.newId);
          const message =
            mapped.kind === 'message_taken'
              ? messageRecord(mapped.messageId, contact.contactId, engine.action, facts, deps.clock)
              : undefined;
          await deps.outcomeSink.record({
            sessionId,
            contactId: contact.contactId,
            outcome: mapped,
            ...(message ? { message } : {}),
          });
          return mapped;
        })();
        return finished;
      };

      return Object.freeze({
        sessionId,
        contact,
        mode,
        handler: conversation.handler,
        signal: conversation.signal,
        tick: conversation.tick,
        outcome: conversation.outcome,
        noteInterrupted: conversation.noteInterrupted,
        finish,
        openingLine: policy.openingLine(mode),
        targetLabel: (targetId: string) => labels.get(targetId),
      });
    },
  };
}

/** Maps the engine's outcome and how the channel saw the end to the one `CallOutcome` of the session. */
export function toCallOutcome(
  engine: ConversationOutcome,
  how: EndHow,
  mode: HostMode,
  newId: () => string,
): CallOutcome {
  const taken = (why: Extract<CallOutcome, { kind: 'message_taken' }>['why']): CallOutcome => ({
    kind: 'message_taken',
    messageId: newId(),
    why,
  });
  const { action, cause } = engine;

  if (how.by === 'forward_result') {
    const { result } = how;
    // A forward the channel could not complete falls back to a message, never to silence.
    if (action.type !== 'forward' || action.targetId !== result.targetId || result.reached === 'no') {
      return taken('forward_failed');
    }
    return { kind: 'forwarded', targetId: result.targetId, mode: result.mode, reached: result.reached };
  }

  switch (action.type) {
    case 'forward':
      // The engine chose a forward, but the channel reported no forward result: nobody was put through.
      return taken('forward_failed');
    case 'take_message':
      if (cause === 'decision') return taken(mode === 'message_only' ? 'operator_unavailable' : 'no_fit');
      return taken('limit_reached');
    case 'end':
      if (cause === 'caller_ended') return { kind: 'ended', why: 'caller_hung_up' };
      if (engine.verdict && engine.verdict.verdict !== 'allow') return { kind: 'ended', why: engine.verdict.reason };
      return { kind: 'ended', why: 'completed' };
  }
}

/**
 * The message kept for the operator: what the model recorded in its
 * take_message action, filled in from the screening answers. Every field is
 * caller-stated and untrusted.
 */
function messageRecord(
  id: string,
  contactId: string,
  action: DecisionAction,
  facts: Readonly<Record<string, string>>,
  clock: Clock,
): MessageRecord {
  const stated = action.type === 'take_message' ? action.message : {};
  const callerName = stated.callerName ?? facts.name;
  const reason = stated.reason ?? facts.reason;
  const note = stated.note ?? (facts.company ? `Company: ${facts.company}` : undefined);
  const summary =
    [callerName && `From ${callerName}`, reason && `about ${reason}`].filter(Boolean).join(' ') || 'No details given.';
  return {
    id,
    contactId,
    ...(callerName ? { callerName } : {}),
    ...(stated.callbackNumber ? { callbackNumber: stated.callbackNumber } : {}),
    ...(reason ? { reason } : {}),
    ...(note ? { note } : {}),
    summary,
    summaryProvenance: 'summary',
    createdAt: new Date(clock.now()).toISOString(),
  };
}
