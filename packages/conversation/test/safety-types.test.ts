import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ConversationLimits, ConversationMonitor, GuardVerdict, MonitorEvent } from '../src/index.js';
import * as engine from '../src/index.js';

describe('conversation safety types', () => {
  it('conversation safety types compile and are exported', () => {
    const verdicts: Record<MonitorEvent['type'], GuardVerdict | undefined> = {
      turn: { verdict: 'refuse', reason: 'override_attempt' },
      reply: { verdict: 'end', reason: 'limit_output' },
      reply_replaced: undefined,
      silence: { verdict: 'handoff', reason: 'limit_silence' },
      dtmf: { verdict: 'restart', reason: 'loop_detected' },
      tool_call: undefined,
      counter: { verdict: 'allow', reason: 'limit_turns' },
    };
    const monitor: ConversationMonitor = { observe: (event) => verdicts[event.type] };

    const seen = (['turn', 'reply', 'silence', 'dtmf'] as const).map((type) => {
      const event: MonitorEvent =
        type === 'turn'
          ? {
              type,
              sessionId: 's1',
              turn: {
                sessionId: 's1',
                contact: { contactId: 'c1', assurance: 'claimed' },
                modality: 'dtmf',
                parts: [],
              },
            }
          : type === 'reply'
            ? { type, sessionId: 's1', event: { type: 'interrupt', sessionId: 's1' } }
            : type === 'silence'
              ? { type, sessionId: 's1', silentMs: 9000 }
              : { type, sessionId: 's1', digits: '0' };
      return monitor.observe(event)?.verdict;
    });
    expect(seen).toEqual(['refuse', 'end', 'handoff', 'restart']);

    // @ts-expect-error the reason-code union is closed
    const open: GuardVerdict = { verdict: 'end', reason: 'because' };
    expect(open).toBeDefined();

    expectTypeOf<keyof ConversationLimits>().toEqualTypeOf<
      | 'maxTurns'
      | 'maxDurationMs'
      | 'maxRepeatedReplies'
      | 'maxOutputCharsPerTurn'
      | 'maxSilenceMs'
      | 'maxTokensPerTurn'
      | 'maxToolCalls'
      | 'maxDtmfPerMinute'
      | 'maxCostUnits'
    >();
    expectTypeOf<ConversationLimits>().toEqualTypeOf<Required<ConversationLimits>>();

    // The full runtime export list is snapshotted in contact-assurance.test.ts.
    expect(Object.keys(engine)).toContain('validateLimits');
    // Types only: the safety ports add no runtime export.
    const safetyNames = [
      'ConversationLimits',
      'ConversationMonitor',
      'GuardReasonCode',
      'GuardVerdict',
      'MonitorEvent',
    ];
    for (const name of safetyNames) expect(Object.keys(engine)).not.toContain(name);
  });
});
