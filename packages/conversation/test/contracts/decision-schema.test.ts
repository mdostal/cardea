import { describe, expect, it } from 'vitest';
import { DECISION_CAPS, TurnDecisionSchema } from '../../src/index.js';

const facts = (count: number, key = (i: number) => `q${i}`, value = 'yes') =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [key(i), value]));

/** The path of the first issue, or undefined when the decision parses. */
const failedAt = (decision: unknown) => {
  const result = TurnDecisionSchema.safeParse(decision);
  return result.success ? undefined : result.error.issues.map((issue) => issue.path.join('.'));
};

describe('TurnDecisionSchema', () => {
  it('caps are enforced at the boundary', () => {
    const atCap = {
      say: 'x'.repeat(DECISION_CAPS.say),
      action: {
        type: 'take_message',
        message: {
          callerName: 'n'.repeat(200),
          callbackNumber: '5'.repeat(200),
          reason: 'r'.repeat(200),
          note: 'o'.repeat(500),
        },
      },
      facts: { ...facts(15), ['k'.repeat(32)]: 'v'.repeat(200) },
    };
    expect(failedAt(atCap)).toBeUndefined();
    expect(failedAt({ say: 'Hello.', action: null })).toBeUndefined();

    const over = (patch: Record<string, unknown>) => ({ ...atCap, ...patch });
    const message = (field: string, length: number) =>
      over({ action: { type: 'take_message', message: { [field]: 'x'.repeat(length) } } });

    expect(failedAt(over({ say: 'x'.repeat(601) }))).toEqual(['say']);
    expect(failedAt(over({ facts: facts(17) }))).toEqual(['facts']);
    expect(failedAt(over({ facts: { ['k'.repeat(33)]: 'v' } }))?.[0]).toMatch(/^facts/);
    expect(failedAt(over({ facts: { q1: 'v'.repeat(201) } }))).toEqual(['facts.q1']);
    for (const field of ['callerName', 'callbackNumber', 'reason']) {
      expect(failedAt(message(field, 201))).toEqual([`action.message.${field}`]);
    }
    expect(failedAt(message('note', 501))).toEqual(['action.message.note']);
    expect(failedAt(over({ extra: 'instructions' }))).toEqual(['']);
  });
});
