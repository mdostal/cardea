// S1.10: each limit, set small, ends the conversation with its reason code and the scripted limit line.
import { describe, expect, it } from 'vitest';
import {
  type Conversation,
  type ConversationLimits,
  costUnits,
  createLimitCounter,
  defaultLimits,
  type GuardReasonCode,
  normaliseReply,
} from '../../src/index.js';
import {
  collect,
  dtmfTurn,
  fakeClock,
  LINES,
  limits,
  replies,
  type ScriptedLlm,
  say,
  scriptedLlm,
  start,
  turn,
} from './support.js';

interface Case {
  name: string;
  limits: Partial<ConversationLimits>;
  reason: GuardReasonCode;
  llm?: () => ScriptedLlm;
  /** Drives the conversation until the limit is breached; returns the last reply heard. */
  drive: (c: Conversation, clock: ReturnType<typeof fakeClock>) => Promise<string | undefined>;
}

const lastReply = async (c: Conversation, text: string) => replies(await turn(c, text)).at(-1);

const CASES: Case[] = [
  {
    name: 'turns',
    limits: { maxTurns: 2 },
    reason: 'limit_turns',
    drive: async (c) => {
      await turn(c, 'one');
      await turn(c, 'two');
      return lastReply(c, 'three');
    },
  },
  {
    name: 'duration',
    limits: { maxDurationMs: 5_000 },
    reason: 'limit_duration',
    drive: async (c, clock) => {
      await turn(c, 'one');
      clock.advance(5_001);
      return lastReply(c, 'two');
    },
  },
  {
    name: 'repeats',
    limits: { maxRepeatedReplies: 1 },
    reason: 'limit_repeat',
    llm: () => scriptedLlm([say('Could you repeat that?')]),
    drive: async (c) => {
      await turn(c, 'one');
      await turn(c, 'two'); // the first repeat is allowed
      return lastReply(c, 'three');
    },
  },
  {
    name: 'output characters',
    limits: { maxOutputCharsPerTurn: 10 },
    reason: 'limit_output',
    llm: () => scriptedLlm([say('This reply is far longer than ten characters.')]),
    drive: (c) => lastReply(c, 'one'),
  },
  {
    name: 'silence',
    limits: { maxSilenceMs: 3_000 },
    reason: 'limit_silence',
    drive: async (c, clock) => {
      await turn(c, 'one');
      clock.advance(3_000);
      expect(c.tick()).toBeUndefined();
      clock.advance(1);
      expect(c.tick()).toEqual({ verdict: 'end', reason: 'limit_silence' });
      return c.outcome()?.finalLine;
    },
  },
  {
    name: 'tokens',
    limits: { maxTokensPerTurn: 5 },
    reason: 'limit_tokens',
    llm: () => scriptedLlm([say('Hello.')], { inputTokens: 1, outputTokens: 6 }),
    drive: (c) => lastReply(c, 'one'),
  },
  {
    name: 'cost units',
    limits: { maxCostUnits: 25 },
    reason: 'limit_cost',
    // 2 + 4 * 2 = 10 units a call: 10, 20, then 30 breaches 25.
    llm: () => scriptedLlm([say('One.'), say('Two.'), say('Three.')], { inputTokens: 2, outputTokens: 2 }),
    drive: async (c) => {
      await turn(c, 'one');
      await turn(c, 'two');
      return lastReply(c, 'three');
    },
  },
  {
    name: 'DTMF per minute',
    limits: { maxDtmfPerMinute: 4 },
    reason: 'limit_dtmf',
    drive: async (c) => {
      await collect(c.handler(dtmfTurn('12'), new AbortController().signal));
      return replies(await collect(c.handler(dtmfTurn('345'), new AbortController().signal))).at(-1);
    },
  },
];

describe('noteActivity', () => {
  it('restarts the silence count and nothing else', async () => {
    const clock = fakeClock();
    const conversation = await start({ clock, limits: limits({ maxSilenceMs: 3_000, maxDurationMs: 10_000 }) });
    for (let i = 0; i < 3; i += 1) {
      clock.advance(3_000);
      conversation.noteActivity();
      expect(conversation.tick()).toBeUndefined();
    }
    expect(conversation.state()).toMatchObject({ turns: 0, history: [] });
    clock.advance(1_001);
    conversation.noteActivity();
    expect(conversation.tick()).toEqual({ verdict: 'end', reason: 'limit_duration' });
  });
});

describe('limits (S1.10)', () => {
  it.each(CASES)('limit $name ends the conversation', async (c) => {
    const clock = fakeClock();
    const conversation = await start({
      clock,
      limits: limits(c.limits),
      ...(c.llm ? { llm: c.llm() } : {}),
    });
    const last = await c.drive(conversation, clock);
    expect(last).toBe(LINES.limit);
    expect(conversation.outcome()).toMatchObject({
      cause: 'limit',
      verdict: { verdict: 'end', reason: c.reason },
      action: { type: 'take_message' },
    });
    expect(conversation.state().ended).toBe(true);
    expect(conversation.state().history.at(-1)).toEqual({ role: 'assistant', text: LINES.limit });
    expect(conversation.signal.aborted).toBe(true);
  });

  it('a limit breached inside a turn yields the line then an end event with the reason', async () => {
    const conversation = await start({ limits: limits({ maxTurns: 0 }) });
    const events = await turn(conversation, 'one');
    expect(events.map((e) => e.type)).toEqual(['reply', 'end']);
    expect(events[1]).toEqual({ type: 'end', sessionId: 'session-1', reason: 'limit_turns' });
  });

  it('DTMF older than a minute falls out of the window', () => {
    const counter = createLimitCounter({ ...defaultLimits, maxDtmfPerMinute: 2 });
    expect(counter.note({ type: 'dtmf', atMs: 0 })).toBeUndefined();
    expect(counter.note({ type: 'dtmf', atMs: 1 })).toBeUndefined();
    expect(counter.note({ type: 'dtmf', atMs: 60_000 })).toBeUndefined();
    expect(counter.note({ type: 'dtmf', atMs: 60_001 })).toBeUndefined();
    expect(counter.note({ type: 'dtmf', atMs: 60_002 })).toEqual({ verdict: 'end', reason: 'limit_dtmf' });
  });

  it('tool calls are counted and breach at once with the default of zero', () => {
    const counter = createLimitCounter(defaultLimits);
    expect(counter.note({ type: 'tool_call', tool: 'anything' })).toEqual({
      verdict: 'end',
      reason: 'limit_tool_calls',
    });
  });

  it('a repeat that was reworded before it was spoken is not counted', () => {
    const counter = createLimitCounter(defaultLimits);
    counter.note({ type: 'reply', text: 'I do not know.' });
    counter.note({ type: 'reply_replaced', text: 'Never said.' });
    expect(counter.totals().repeats).toBe(0);
    for (let i = 0; i < 6; i += 1) {
      expect(counter.note({ type: 'reply', text: 'I do not know.' })).toBeUndefined();
      counter.note({ type: 'reply_replaced', text: 'I do not know.' });
    }
    expect(counter.totals().repeats).toBe(0);
  });

  it('repeats compare normalised replies, cost units are input plus four times output', () => {
    expect(normaliseReply('Could you  repeat THAT?')).toBe(normaliseReply('could you repeat that'));
    expect(costUnits({ inputTokens: 3, outputTokens: 2 })).toBe(11);
  });

  it('limits must be finite', async () => {
    await expect(start({ limits: limits({ maxTurns: Number.POSITIVE_INFINITY }) })).rejects.toThrow(RangeError);
  });
});
