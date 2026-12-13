// Fakes for the translation tests (ui-translation): a scripted translator, a model port that keeps
// every request, and a host wired the way the composition root wires it. Test-only: `src/` never
// imports it. Placeholder names, the fictional 555-01xx range and example.com only.
import type { LlmAdapter, LlmRequest, LlmResponse, Turn } from '@cardea/conversation';
import type { TranslateRequest, TranslateResult, Translator } from '../../src/contracts/index.js';
import { type ConversationEventBus, createEventBus, withEvents } from '../../src/events/index.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { CHANNEL, type FakeClock, fakeClock, SCOPE_ID } from './record-events.js';
import { createStubHost } from './stub-host.js';

/** A translator that answers with `answer`, keeping each request. */
export function scriptedTranslator(
  answer: (req: TranslateRequest) => TranslateResult | Promise<TranslateResult> = (req) => ({
    text: `[${req.to}] ${req.text}`,
    detected: 'de',
  }),
): Translator & { requests: TranslateRequest[] } {
  const requests: TranslateRequest[] = [];
  return {
    requests,
    async translate(req) {
      requests.push(req);
      return answer(req);
    },
  };
}

/** A promise the test resolves by hand. */
export function gate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** A model port that keeps every request and answers with `value`, or throws what `value` throws. */
export function capturingLlm(value: (req: LlmRequest<unknown>) => unknown): LlmAdapter & {
  requests: LlmRequest<unknown>[];
} {
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.capturing',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(req as LlmRequest<unknown>);
      const answer = req.schema.parse(value(req as LlmRequest<unknown>));
      return { value: answer, usage: { inputTokens: 10, outputTokens: 10 }, finishReason: 'stop', model: 'fake' };
    },
  };
}

export const CONTACT = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };

/** A text turn from the caller. */
export function callerTurn(sessionId: string, text: string): Turn {
  return { sessionId, contact: CONTACT, modality: 'text', parts: [{ type: 'text', text, origin: 'party' }] };
}

/** A bus on a fake clock, an event-decorated stub host and every event the bus delivered. */
export function eventedHost(replies: readonly string[], clock: FakeClock = fakeClock()) {
  const bus: ConversationEventBus = createEventBus({ clock });
  const events: ConversationEvent[] = [];
  bus.subscribe({ scopeId: SCOPE_ID }, (event) => {
    events.push(event);
  });
  const host = withEvents(createStubHost({ replies }), bus, { scopeId: SCOPE_ID, channel: CHANNEL, clock });
  return { bus, clock, events, host };
}

export const BEGIN = { channelSessionRef: 'call-1', contact: CONTACT, callerLabel: 'Sam Placeholder' };
