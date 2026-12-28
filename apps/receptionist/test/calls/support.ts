// Shared fakes for the post-call tests (s1-call-outcomes): a scripted model,
// fictional contacts, a recording outcome sink and a memory spy. No network,
// no host clock, no personal data.
import {
  type ContactRef,
  type ConversationConfig,
  type ConversationOutcome,
  createRulesProvider,
  defaultLimits,
  type HistoryMessage,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type Turn,
} from '@cardea/conversation';
import type { FinishDeps, FinishingConversation } from '../../src/calls/finish.js';
import { createInMemoryMemory, type InMemoryMemory, type MemoryCapability } from '../../src/calls/memory-seam.js';
import type { MessageFields } from '../../src/calls/message.js';
import type { OutcomeSink } from '../../src/contracts/index.js';

export const ATTESTED: ContactRef = Object.freeze({
  contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
  assurance: 'carrier_attested',
});
export const CLAIMED: ContactRef = Object.freeze({ contactId: 'ct_bbbbbbbbbbbbbbbbbbbbbbbb', assurance: 'claimed' });
export const OTHER: ContactRef = Object.freeze({
  contactId: 'ct_cccccccccccccccccccccccc',
  assurance: 'carrier_attested',
});

export const NOW = '2026-01-02T03:04:05.000Z';

export const HISTORY: readonly HistoryMessage[] = Object.freeze([
  { role: 'assistant', text: 'Hello, you have reached the front desk. Who is calling?' },
  { role: 'party', text: 'This is Sam Example from Example Widgets, about an order.' },
]);

/** A model that answers every call with `answer`, or throws it, recording each request. */
export function fakeLlm(answer: unknown | LlmError): LlmAdapter & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.fake',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(req as LlmRequest<unknown>);
      if (answer instanceof LlmError) throw answer;
      return { value: answer as T, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake-1' };
    },
  };
}

/** A notes answer in the PANT-3658 shape: no summary or decisions, and no day due on any action, unless given. */
export const notesAnswer = (value: {
  topics: unknown[];
  actions: Array<Record<string, unknown>>;
  summary?: string;
  decisions?: unknown[];
}) => ({
  summary: '',
  decisions: [],
  ...value,
  actions: value.actions.map((action) => ({ due: null, due_words: null, ...action })),
});

export const failingLlm = () => fakeLlm(new LlmError('unavailable', false, 'the fake model is down'));

export type SinkEntry = Parameters<OutcomeSink['record']>[0];

export function recordingSink(): OutcomeSink & { entries: SinkEntry[] } {
  const entries: SinkEntry[] = [];
  return {
    entries,
    async record(entry) {
      entries.push(structuredClone(entry));
    },
  };
}

/** A memory that records every `put` before passing it to an in-memory contract. */
export function memorySpy(inner: InMemoryMemory = createInMemoryMemory()): MemoryCapability & {
  puts: { key: string; value: unknown; opts: unknown }[];
  inner: InMemoryMemory;
} {
  const puts: { key: string; value: unknown; opts: unknown }[] = [];
  return {
    puts,
    inner,
    async put(key, value, opts) {
      puts.push({ key, value: structuredClone(value), opts: structuredClone(opts) });
      return inner.put(key, value, opts);
    },
    get: (key, opts) => inner.get(key, opts),
  };
}

export function finishDeps(
  overrides: Partial<FinishDeps> = {},
): FinishDeps & { sink: ReturnType<typeof recordingSink> } {
  let n = 0;
  return {
    summary: { llm: failingLlm() },
    newMessageId: () => `msg-${++n}`,
    now: () => NOW,
    ...overrides,
    sink: (overrides.sink as ReturnType<typeof recordingSink>) ?? recordingSink(),
  };
}

export function endedConversation(
  outcome: ConversationOutcome | undefined,
  opts: { contact?: ContactRef; messageAfterForward?: MessageFields; history?: readonly HistoryMessage[] } = {},
): FinishingConversation {
  return {
    sessionId: 'session-1',
    contact: opts.contact ?? ATTESTED,
    outcome: () => outcome,
    state: () => ({ history: opts.history ?? HISTORY }),
    ...(opts.messageAfterForward ? { messageAfterForward: () => opts.messageAfterForward } : {}),
  };
}

/** The engine config for host tests, minus memory; `llm` is supplied per test. */
export function engineConfig(llm: LlmAdapter): Omit<ConversationConfig, 'memory' | 'memoryKeys'> {
  let now = 1_000;
  return {
    rules: createRulesProvider({ shipped: 'Toy rules: be brief.' }).rules(),
    limits: defaultLimits,
    llm,
    guard: () => ({ verdict: 'allow', reason: 'policy_violation' }),
    clock: { now: () => (now += 10) },
    allowedTargets: [{ id: 'desk', label: 'Front desk' }],
    scriptedLines: {
      apology: 'Sorry, could you say that again?',
      limit: 'I have to end our conversation here.',
      refusal: 'I cannot help with that.',
      handoff: 'I will take a message and pass it on.',
    },
  };
}

export function partyTurn(sessionId: string, contact: ContactRef, text: string): Turn {
  return { sessionId, contact, modality: 'text', parts: [{ type: 'text', text, origin: 'party' }] };
}

export async function drain(iterable: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of iterable) {
    // consume
  }
}
