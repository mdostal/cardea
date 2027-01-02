import type { ConversationState, DecisionAction } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createActionGate } from '../../src/screening/index.js';
import { baseConfig } from './fixtures.js';

const state = (facts: Record<string, string>): ConversationState => ({
  turns: 3,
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
  facts,
  history: [],
  ended: false,
});

const screened = { name: 'Alex Example', company: 'Example Ltd' };
const forward = (targetId: string): DecisionAction => ({ type: 'forward', targetId });

describe('action gate', () => {
  it('forward only when screened and configured', () => {
    const gate = createActionGate(baseConfig());

    expect(gate.check(forward('studio-desk'), screened)).toEqual({ action: forward('studio-desk') });
    expect(gate(forward('studio-desk'), state(screened))).toEqual(forward('studio-desk'));

    // `reason` is optional, so a missing answer to it does not block.
    expect(gate.check(forward('studio-desk'), { name: 'Alex Example' })).toEqual({
      action: { type: 'take_message', message: {} },
      reason: 'screening incomplete',
    });
    expect(gate.check(forward('studio-desk'), { name: 'Alex Example', company: '   ' }).reason).toBe(
      'screening incomplete',
    );
    expect(gate.check(forward('other-desk'), screened)).toEqual({
      action: { type: 'take_message', message: {} },
      reason: 'no such target',
    });
    expect(gate(forward('+13125550123'), state(screened)).type).toBe('take_message');
    expect(gate(forward('13125550123'), state(screened)).type).toBe('take_message');

    const message: DecisionAction = { type: 'take_message', message: { callerName: 'Alex Example' } };
    const end: DecisionAction = { type: 'end', reason: 'caller_request' };
    for (const facts of [{}, screened]) {
      expect(gate(message, state(facts))).toBe(message);
      expect(gate(end, state(facts))).toBe(end);
    }
  });

  it('facts under keys no question names do not count as answers', () => {
    const gate = createActionGate(baseConfig());
    expect(gate.check(forward('studio-desk'), { name: 'Alex Example', compan: 'Example Ltd' }).reason).toBe(
      'screening incomplete',
    );
  });
});
