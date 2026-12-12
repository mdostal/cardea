// The conversation host (s1-console-channel, D34): the one place a channel
// session becomes an engine conversation. Every channel and voice runtime
// calls it, so the console, phone and local voice paths share one set of
// limits, one gate and one guard. It holds no channel code: a channel reads
// and writes its own medium and hands the host turns and an `EndHow`.
//
// It builds each session's engine configuration (screening policy, mode,
// guard, monitor, fixed lines) and runs it through s1-call-outcomes'
// `createCallHost`, which owns finishing: the one `CallOutcome`, the summary,
// the message record, memory and the outcome sink.
import {
  type Clock,
  type ContactRef,
  type ConversationLimits,
  type ConversationMonitor,
  type LlmAdapter,
  LlmError,
  type OutputGuard,
  type ScriptedLines,
} from '@cardea/conversation';
import { createCallHost } from '../calls/host.js';
import type { MemoryCapability } from '../calls/memory-seam.js';
import type { ConversationHost, LiveConversation, OutcomeSink, ScreeningConfig } from '../contracts/index.js';
import { createScreeningPolicy, type ScreeningPolicyHandle } from '../screening/index.js';
import { createLeakCheck } from './leak.js';

export type HostMode = 'screen' | 'message_only';

/** What a guard or monitor factory knows about the session it serves. */
export interface HostSessionInfo {
  sessionId: string;
  contact: ContactRef;
  mode: HostMode;
  /** The session's rules text, which no reply may repeat. */
  rulesText: string;
}

/** Everything the host needs; each session reads the config and builds its policy afresh. */
export interface ConversationHostDeps {
  /** The receptionist's screening config: target ids and labels only. */
  loadConfig(): Promise<ScreeningConfig>;
  llm(): Promise<LlmAdapter>;
  /** The model for the post-call summary; defaults to none, which gives the template summary. */
  summaryLlm?(): Promise<LlmAdapter>;
  /** Builds the screening policy from a config; defaults to `createScreeningPolicy`. */
  policy?: (config: ScreeningConfig) => ScreeningPolicyHandle;
  /** The receptionist's memory; the engine reads it, only `finish` writes. */
  memory?: MemoryCapability;
  clock: Clock;
  newId(): string;
  outcomeSink: OutcomeSink;
  guardFactory(info: HostSessionInfo): OutputGuard;
  monitorFactory?(info: HostSessionInfo): ConversationMonitor | undefined;
  limits: ConversationLimits;
}

/** A `LiveConversation` as the host builds it: the contact, the mode and the opening line are always set. */
export interface HostedConversation extends LiveConversation {
  readonly contact: ContactRef;
  readonly mode: HostMode;
  readonly openingLine: string;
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
 * The guard for tests and the `talk` console until s1-safety-minimum's guard
 * is merged: it refuses a reply that carries 8 or more words of the rules, a
 * target's number or a listed secret, and allows the rest; the engine's own
 * limits still hold. It is refused for anything but tests and `talk`, so it
 * can never sit on a live call.
 */
export function unsafeDevGuard(
  purpose: 'test' | 'talk',
  info: HostSessionInfo,
  protectedTexts: { numbers?: readonly string[]; secrets?: readonly string[] } = {},
): OutputGuard {
  if (purpose !== 'test' && purpose !== 'talk') {
    throw new Error('unsafeDevGuard is for tests and `cardea talk` only; a live channel needs the safety guard');
  }
  const check = createLeakCheck({ rulesTexts: [info.rulesText], ...protectedTexts });
  return (event) => {
    const parts = event.type === 'reply' ? event.reply.parts : event.type === 'partial' ? event.parts : [];
    const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
    return check.leaks(text)
      ? { verdict: 'refuse', reason: 'extraction_attempt' }
      : { verdict: 'allow', reason: 'policy_violation' };
  };
}

/** A summary model that always fails, so the summary is the deterministic template. */
const noSummaryModel: LlmAdapter = Object.freeze({
  id: 'llm.none',
  async generate(): Promise<never> {
    throw new LlmError('unavailable', false, 'no summary model');
  },
});

export function createConversationHost(deps: ConversationHostDeps): HostedConversationHost {
  const makePolicy = deps.policy ?? createScreeningPolicy;

  return {
    async begin({ channelSessionRef, contact, mode = 'screen' }) {
      if (channelSessionRef.length === 0) throw new TypeError('a channel session needs a reference');
      const config = await deps.loadConfig();
      // Message-only offers no forward at all: the rules are the no-target variant and the gate knows no target.
      const effective: ScreeningConfig =
        mode === 'message_only' ? Object.freeze({ ...config, forwardTargets: Object.freeze([]) }) : config;
      const policy = makePolicy(effective);
      const rules = policy.rules();
      const sessionId = deps.newId();
      const info: HostSessionInfo = Object.freeze({ sessionId, contact, mode, rulesText: rules.text });
      const monitor = deps.monitorFactory?.(info);

      const calls = createCallHost({
        engine: {
          rules,
          limits: deps.limits,
          llm: await deps.llm(),
          guard: deps.guardFactory(info),
          clock: deps.clock,
          allowedTargets: effective.forwardTargets.map(({ id, label }) => ({ id, label })),
          gate: policy.gate,
          ...(monitor ? { monitor } : {}),
          scriptedLines: hostScriptedLines(config),
          protectedTexts: [rules.text],
        },
        ...(deps.memory ? { memory: deps.memory } : {}),
        finish: {
          summary: { llm: deps.summaryLlm ? await deps.summaryLlm() : noSummaryModel },
          sink: deps.outcomeSink,
          newMessageId: deps.newId,
          now: () => new Date(deps.clock.now()).toISOString(),
        },
        newSessionId: () => sessionId,
      });
      const live = await calls.begin({ channelSessionRef, contact, mode });

      return Object.freeze({
        sessionId: live.sessionId,
        handler: live.handler,
        signal: live.signal,
        tick: () => live.tick(),
        outcome: () => live.outcome(),
        finish: live.finish,
        contact,
        mode,
        openingLine: policy.openingLine(mode),
      });
    },
  };
}
