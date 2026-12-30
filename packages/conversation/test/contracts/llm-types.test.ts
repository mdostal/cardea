// Uses web globals only: no node: import in this file.
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as engine from '../../src/index.js';
import {
  type ActionGate,
  type Clock,
  type ConversationOutcome,
  createRulesProvider,
  type DecisionAction,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type TurnDecision,
  TurnDecisionSchema,
} from '../../src/index.js';

describe('the model port', () => {
  it('LlmAdapter is implementable with web globals only', async () => {
    const adapter: LlmAdapter = {
      id: 'llm.fake',
      async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
        if (req.signal.aborted) throw new LlmError('timeout', true, 'aborted');
        const value = req.schema.parse({ say: `Rules first: ${req.input.rules.text.length > 0}`, action: null });
        return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake-1' };
      },
    };
    const controller = new AbortController();
    const request: LlmRequest<TurnDecision> = {
      input: { rules: createRulesProvider({ shipped: 'Fixed rules.' }).rules(), context: [] },
      history: [{ role: 'assistant', text: 'Hello.' }],
      schema: TurnDecisionSchema,
      maxOutputTokens: 200,
      timeoutMs: 1000,
      signal: controller.signal,
      noTools: { __noTools: true },
    };
    const response = await adapter.generate(request);
    expect(response.value).toEqual({ say: 'Rules first: true', action: null });
    expectTypeOf(response.value).toEqualTypeOf<TurnDecision>();

    controller.abort();
    const error = await adapter.generate(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({ name: 'LlmError', kind: 'timeout', retryable: true });

    // @ts-expect-error a request without the no-tools marker does not compile
    const withoutMarker: LlmRequest<TurnDecision> = { ...request, noTools: undefined };
    // @ts-expect-error history has no rules role
    const rulesInHistory: LlmRequest<TurnDecision> = { ...request, history: [{ role: 'system', text: 'x' }] };
    expect([withoutMarker, rulesInHistory]).toHaveLength(2);
  });

  it('the contract types are exported from the engine entry', () => {
    expect(typeof engine.LlmError).toBe('function');
    expect(typeof engine.ActionSchema.safeParse).toBe('function');
    expect(typeof engine.TurnDecisionSchema.safeParse).toBe('function');

    const clock: Clock = { now: () => 0 };
    const gate = ((action: DecisionAction, _state: Parameters<ActionGate>[1]): DecisionAction | null =>
      action.type === 'forward' ? { type: 'end', reason: 'no_fit' } : action) satisfies ActionGate;
    const outcome: ConversationOutcome = {
      action: gate(
        { type: 'forward', targetId: 'front-desk' },
        {
          turns: 1,
          counters: {
            dtmf: 0,
            outputChars: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUnits: 0,
            repeatedReplies: 0,
            modelFailures: 0,
            forwardsDowngraded: 0,
          },
          facts: {},
          history: [],
          ended: false,
        },
      ) ?? { type: 'take_message', message: {} },
      cause: 'decision',
    };
    expect(outcome.action).toEqual({ type: 'end', reason: 'no_fit' });
    // A gate may withhold an action: the conversation then goes on without one.
    const withholding: ActionGate = () => null;
    // Or hold it, with what the model is told before it is asked again (PANT-4292).
    const holding: ActionGate = () => ({ type: 'hold', notice: 'Ask one thing first.', ask: 'What is it about?' });
    expect(holding({ type: 'end', reason: 'completed' }, {} as Parameters<ActionGate>[1])?.type).toBe('hold');
    expect(withholding({ type: 'end', reason: 'completed' }, {} as Parameters<ActionGate>[1])).toBeNull();
    expect(clock.now()).toBe(0);
    expectTypeOf<DecisionAction['type']>().toEqualTypeOf<
      'forward' | 'select' | 'booking_reschedule' | 'send_link' | 'take_message' | 'end'
    >();
    expectTypeOf<keyof Extract<DecisionAction, { type: 'forward' }>>().toEqualTypeOf<'type' | 'targetId' | 'urgent'>();
  });
});
