import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type ContactSessionRate,
  type ConversationLimits,
  defaultLimits,
  type GuardVerdict,
  type LimitCounter,
  type LimitEvent,
  type ReceptionistSessionLimits,
  type Transport,
  validateLimits,
} from '../src/index.js';

const KEYS = [
  'maxTurns',
  'maxDurationMs',
  'maxRepeatedReplies',
  'maxOutputCharsPerTurn',
  'maxSilenceMs',
  'maxTokensPerTurn',
  'maxToolCalls',
  'maxDtmfPerMinute',
  'maxCostUnits',
] as const;

describe('conversation limits (B4.30)', () => {
  it('no optional or unlimited member', () => {
    expectTypeOf<ConversationLimits>().toEqualTypeOf<Required<ConversationLimits>>();
    expectTypeOf<keyof ConversationLimits>().toEqualTypeOf<(typeof KEYS)[number]>();
    expectTypeOf<ConversationLimits[keyof ConversationLimits]>().toEqualTypeOf<number>();

    const { maxCostUnits: _dropped, ...missing } = defaultLimits;
    // @ts-expect-error every member is required
    const partial: ConversationLimits = missing;
    expect(() => validateLimits(partial)).toThrow(/maxCostUnits/);

    for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, -1]) {
      for (const key of KEYS) {
        expect(() => validateLimits({ ...defaultLimits, [key]: bad })).toThrow(new RegExp(key));
      }
    }
    // @ts-expect-error a limit is a number, not a flag for unlimited
    expect(() => validateLimits({ ...defaultLimits, maxTurns: 'unlimited' })).toThrow(/maxTurns/);
    // @ts-expect-error unknown members are refused
    expect(() => validateLimits({ ...defaultLimits, maxNothing: 1 })).toThrow(/maxNothing/);

    const checked = validateLimits({ ...defaultLimits, maxToolCalls: 2 });
    expect(checked.maxToolCalls).toBe(2);
    expect(Object.isFrozen(checked)).toBe(true);
  });

  it('defaults are finite', () => {
    expect(Object.keys(defaultLimits).sort()).toEqual([...KEYS].sort());
    for (const key of KEYS) {
      expect(Number.isFinite(defaultLimits[key])).toBe(true);
      expect(defaultLimits[key]).toBeGreaterThanOrEqual(0);
    }
    expect(defaultLimits.maxToolCalls).toBe(0);
    expect(Object.isFrozen(defaultLimits)).toBe(true);
    expect(validateLimits(defaultLimits)).toEqual(defaultLimits);
  });

  it('engine counter owns enforcement', () => {
    expectTypeOf<LimitCounter['note']>().parameters.toEqualTypeOf<[LimitEvent]>();
    expectTypeOf<LimitCounter['note']>().returns.toEqualTypeOf<GuardVerdict | undefined>();

    // A Transport has no member that reads or holds limits.
    expectTypeOf<keyof Transport>().toEqualTypeOf<'inbound' | 'send' | 'close' | 'signal' | 'terminate'>();
    type TransportMentionsLimits = ConversationLimits extends Transport[keyof Transport] ? true : false;
    expectTypeOf<TransportMentionsLimits>().toEqualTypeOf<false>();

    // A toy engine counter: limits in, verdicts out, nothing from the model.
    const limits = validateLimits({ ...defaultLimits, maxTurns: 2, maxToolCalls: 0 });
    let turns = 0;
    const counter: LimitCounter = {
      note(event) {
        if (event.type === 'turn' && ++turns > limits.maxTurns) return { verdict: 'end', reason: 'limit_turns' };
        if (event.type === 'tool_call' && limits.maxToolCalls === 0) {
          return { verdict: 'refuse', reason: 'limit_tool_calls' };
        }
        return undefined;
      },
    };
    expect(counter.note({ type: 'tool_call', tool: 'calendar' })).toEqual({
      verdict: 'refuse',
      reason: 'limit_tool_calls',
    });
    expect([1, 2, 3].map(() => counter.note({ type: 'turn' })?.verdict)).toEqual([undefined, undefined, 'end']);

    // Reserved for core, as types only.
    const reserved: ReceptionistSessionLimits = {
      maxConcurrentSessions: 2,
      perContactSessionRate: { maxSessions: 3, perMs: 60 * 60 * 1000 },
    };
    expectTypeOf<ReceptionistSessionLimits['perContactSessionRate']>().toEqualTypeOf<ContactSessionRate>();
    expectTypeOf<ReceptionistSessionLimits>().toEqualTypeOf<Required<ReceptionistSessionLimits>>();
    expect(reserved.maxConcurrentSessions).toBe(2);
  });
});
