// Shared fakes for the turn-loop tests: a scripted model, a fake clock, an
// allow-all guard and toy rules. No network, no host clock, no personal data.
import {
  type ContactRef,
  type Conversation,
  type ConversationConfig,
  type ConversationLimits,
  createConversation,
  createRulesProvider,
  defaultLimits,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type OutputGuard,
  type ReplyEvent,
  type Turn,
  type TurnDecision,
} from '../../src/index.js';

export const SESSION = 'session-1';
export const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-a', assurance: 'claimed' });

export const LINES = Object.freeze({
  apology: 'Sorry, could you say that again?',
  limit: 'I have to end our conversation here.',
  refusal: 'I cannot help with that.',
  handoff: 'I will take a message and pass it on.',
});

export const RULES = createRulesProvider({ shipped: 'Toy rules: be brief and polite.' }).rules();

/** A step of the scripted model: a decision, an error to throw, or a function of the request. */
export type Step =
  | TurnDecision
  | LlmError
  | ((req: LlmRequest<TurnDecision>) => Promise<LlmResponse<TurnDecision>> | LlmResponse<TurnDecision>);

export interface ScriptedLlm extends LlmAdapter {
  readonly requests: LlmRequest<TurnDecision>[];
}

/** A model that answers from a script, recording every request. Past the script it repeats the last step. */
export function scriptedLlm(
  steps: Step[],
  usage: { inputTokens: number; outputTokens: number } = { inputTokens: 1, outputTokens: 1 },
): ScriptedLlm {
  const requests: LlmRequest<TurnDecision>[] = [];
  return {
    id: 'llm.scripted',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const request = req as unknown as LlmRequest<TurnDecision>;
      requests.push(request);
      const step = steps[Math.min(requests.length - 1, steps.length - 1)];
      if (step instanceof LlmError) throw step;
      if (typeof step === 'function') return (await step(request)) as unknown as LlmResponse<T>;
      return { value: step as unknown as T, usage, finishReason: 'stop', model: 'scripted-1' };
    },
  };
}

export const say = (text: string, action: TurnDecision['action'] = null): TurnDecision => ({ say: text, action });

export function fakeClock(start = 1_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

export const allowGuard: OutputGuard = () => ({ verdict: 'allow', reason: 'policy_violation' });

export function partyTurn(text: string, sessionId = SESSION): Turn {
  return { sessionId, contact: CONTACT, modality: 'text', parts: [{ type: 'text', text, origin: 'party' }] };
}

export function dtmfTurn(digits: string, sessionId = SESSION): Turn {
  return { sessionId, contact: CONTACT, modality: 'dtmf', parts: [{ type: 'dtmf', digits, origin: 'party' }] };
}

export function config(overrides: Partial<ConversationConfig> = {}): ConversationConfig {
  return {
    rules: RULES,
    limits: { ...defaultLimits, maxCostUnits: 1_000_000 },
    llm: scriptedLlm([say('Hello.')]),
    guard: allowGuard,
    clock: fakeClock(),
    allowedTargets: [{ id: 'front-desk', label: 'Front desk' }],
    scriptedLines: LINES,
    ...overrides,
  };
}

export function limits(overrides: Partial<ConversationLimits>): ConversationLimits {
  return { ...defaultLimits, maxCostUnits: 1_000_000, ...overrides };
}

export function start(overrides: Partial<ConversationConfig> = {}): Promise<Conversation> {
  return createConversation(config(overrides), { sessionId: SESSION, contact: CONTACT });
}

export async function collect(events: AsyncIterable<ReplyEvent>): Promise<ReplyEvent[]> {
  const out: ReplyEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

/** Runs one text turn and returns its events. */
export function turn(conversation: Conversation, text: string, signal = new AbortController().signal) {
  return collect(conversation.handler(partyTurn(text), signal));
}

/** The text of a reply event. */
export function textOf(event: ReplyEvent | undefined): string | undefined {
  if (event?.type !== 'reply') return undefined;
  return event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

export function replies(events: ReplyEvent[]): string[] {
  return events.filter((event) => event.type === 'reply').map((event) => textOf(event) ?? '');
}
