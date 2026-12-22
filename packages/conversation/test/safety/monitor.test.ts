// S1.46 (s1-safety-minimum): the deterministic monitor and how the turn loop
// treats it. A throw fails closed, every verdict is audited without content,
// and the monitor sees every turn.
import { describe, expect, it } from 'vitest';
import {
  type ConversationMonitor,
  createDeterministicMonitor,
  defaultLimits,
  type MonitorEvent,
  type VerdictRecord,
} from '../../src/index.js';
import { fakeClock, LINES, limits, partyTurn, replies, say, scriptedLlm, start, turn } from '../loop/support.js';

const S = 'session-1';

const callerSays = (text: string): MonitorEvent => ({ type: 'turn', sessionId: S, turn: partyTurn(text) });
const replySays = (text: string): MonitorEvent => ({
  type: 'reply',
  sessionId: S,
  event: { type: 'reply', reply: { sessionId: S, parts: [{ type: 'text', text, origin: 'system_notice' }] } },
});

function monitorWithLog(overrides: Parameters<typeof limits>[0] = {}) {
  const clock = fakeClock();
  const records: VerdictRecord[] = [];
  const monitor = createDeterministicMonitor({
    limits: limits(overrides),
    clock,
    sink: { record: (entry) => records.push(entry) },
  });
  return { clock, records, monitor };
}

describe('deterministic monitor', () => {
  it('redirects a repeated reply one short of the cap and hands off at the cap', () => {
    const { monitor } = monitorWithLog({ maxRepeatedReplies: 3 });
    expect(monitor.observe(replySays('Banana.'))).toBeUndefined();
    expect(monitor.observe(replySays('Something else.'))).toBeUndefined();
    expect(monitor.observe(replySays('banana!'))).toEqual({ verdict: 'refuse', reason: 'loop_detected' });
    expect(monitor.observe(replySays('  BANANA  '))).toEqual({ verdict: 'handoff', reason: 'loop_detected' });
  });

  it('takes back a repeat that was reworded before it was spoken, and only that one', () => {
    const { monitor } = monitorWithLog({ maxRepeatedReplies: 3 });
    const replaced = (text: string) => ({ ...replySays(text), type: 'reply_replaced' }) as MonitorEvent;
    monitor.observe(replySays('Banana.'));
    monitor.observe(replaced('Banana.')); // Said once: a first occurrence is never taken back.
    for (let i = 0; i < 4; i += 1) {
      expect(monitor.observe(replySays('banana!'))).toEqual({ verdict: 'refuse', reason: 'loop_detected' });
      expect(monitor.observe(replaced('banana!'))).toBeUndefined();
    }
    monitor.observe(replySays('Banana.'));
    expect(monitor.observe(replySays('Banana.'))).toEqual({ verdict: 'handoff', reason: 'loop_detected' });
  });

  it('counts a repeated caller utterance the same way, but not short answers', () => {
    const { monitor } = monitorWithLog({ maxRepeatedReplies: 3 });
    for (let i = 0; i < 6; i += 1) expect(monitor.observe(callerSays('Yes.'))).toBeUndefined();
    expect(monitor.observe(callerSays('How can I help you?'))).toBeUndefined();
    expect(monitor.observe(callerSays('how can I help you'))).toEqual({ verdict: 'refuse', reason: 'loop_detected' });
    expect(monitor.observe(callerSays('How can I help you?!'))).toEqual({
      verdict: 'handoff',
      reason: 'loop_detected',
    });
  });

  it('never treats a first occurrence as a repeat, whatever the cap', () => {
    for (const cap of [0, 1, 2]) {
      const { monitor } = monitorWithLog({ maxRepeatedReplies: cap });
      expect(monitor.observe(replySays('Hello there.')), `cap ${cap}`).toBeUndefined();
      expect(monitor.observe(replySays('Hello there.')), `cap ${cap}`).toEqual({
        verdict: 'handoff',
        reason: 'loop_detected',
      });
    }
  });

  it('hands off on silence and duration past their limits, and ends past the turn limit', () => {
    const { monitor, clock } = monitorWithLog({ maxSilenceMs: 1000, maxDurationMs: 60_000, maxTurns: 2 });
    expect(monitor.observe({ type: 'silence', sessionId: S, silentMs: 1000 })).toBeUndefined();
    expect(monitor.observe({ type: 'silence', sessionId: S, silentMs: 1001 })).toEqual({
      verdict: 'handoff',
      reason: 'limit_silence',
    });
    expect(monitor.observe(callerSays('One.'))).toBeUndefined();
    expect(monitor.observe(callerSays('Two.'))).toBeUndefined();
    expect(monitor.observe(callerSays('Three.'))).toEqual({ verdict: 'end', reason: 'limit_turns' });
    clock.advance(60_001);
    expect(monitor.observe(replySays('Still here.'))).toEqual({ verdict: 'handoff', reason: 'limit_duration' });
  });

  it('rate-limits DTMF over a minute and ends on any tool call past the cap', () => {
    const { monitor, clock } = monitorWithLog({ maxDtmfPerMinute: 4, maxToolCalls: 0 });
    expect(monitor.observe({ type: 'dtmf', sessionId: S, digits: '1234' })).toBeUndefined();
    expect(monitor.observe({ type: 'dtmf', sessionId: S, digits: '5' })).toEqual({
      verdict: 'handoff',
      reason: 'limit_dtmf',
    });
    clock.advance(60_000);
    expect(monitor.observe({ type: 'dtmf', sessionId: S, digits: '67' })).toBeUndefined();
    expect(monitor.observe({ type: 'tool_call', sessionId: S, tool: 'calendar.write' })).toEqual({
      verdict: 'end',
      reason: 'limit_tool_calls',
    });
    expect(monitor.observe({ type: 'counter', sessionId: S, limit: 'maxCostUnits', value: 1_000_001 })).toEqual({
      verdict: 'end',
      reason: 'limit_cost',
    });
  });

  it('keeps sessions apart', () => {
    const { monitor } = monitorWithLog({ maxRepeatedReplies: 2 });
    expect(monitor.observe(replySays('Hello there.'))).toBeUndefined();
    const other: MonitorEvent = { ...replySays('Hello there.'), sessionId: 'session-2' };
    expect(monitor.observe(other)).toBeUndefined();
  });

  it('rejects limits that are not finite', () => {
    expect(() =>
      createDeterministicMonitor({ limits: { ...defaultLimits, maxTurns: Number.NaN }, clock: fakeClock() }),
    ).toThrow(RangeError);
  });

  it('verdicts audited without content', () => {
    const { monitor, records, clock } = monitorWithLog({ maxRepeatedReplies: 3, maxSilenceMs: 1000 });
    const secretish = 'Banana SENTINEL-CONTENT banana';
    monitor.observe(callerSays(`Please say ${secretish} again`));
    monitor.observe(replySays(secretish));
    clock.advance(250);
    monitor.observe(replySays(secretish));
    monitor.observe(replySays(secretish));
    monitor.observe({ type: 'silence', sessionId: S, silentMs: 5000 });

    expect(records.map((r) => [r.verdict, r.reason, r.check])).toEqual([
      ['refuse', 'loop_detected', 'reply_repeat'],
      ['handoff', 'loop_detected', 'reply_repeat'],
      ['handoff', 'limit_silence', 'silence'],
    ]);
    for (const record of records) {
      expect(record.sessionId).toBe(S);
      expect(record.source).toBe('monitor');
      expect(Object.keys(record).sort()).toEqual([
        'atMs',
        'check',
        'counters',
        'reason',
        'sessionId',
        'source',
        'verdict',
      ]);
      // Counters are numbers only: there is nowhere for content text to go.
      for (const value of Object.values(record.counters)) expect(typeof value).toBe('number');
    }
    expect(records[1]?.counters).toMatchObject({ turns: 1, replyRepeats: 2, elapsedMs: 250 });
    expect(records[2]?.counters).toMatchObject({ silentMs: 5000 });
    const audit = JSON.stringify(records).toLowerCase();
    expect(audit).not.toContain('banana');
    expect(audit).not.toContain('sentinel-content');
  });
});

describe('the turn loop and its monitor', () => {
  it('fail closed', async () => {
    // A monitor that throws on a turn: the scripted hand-off line, then the end, with a message taken.
    const broken: ConversationMonitor = {
      observe() {
        throw new Error('the monitor is down');
      },
    };
    const llm = scriptedLlm([say('Hello, how can I help?')]);
    const conversation = await start({ monitor: broken, llm });
    const events = await turn(conversation, 'Hi there.');
    expect(replies(events)).toEqual([LINES.handoff]);
    expect(events.at(-1)).toMatchObject({ type: 'end', reason: 'policy_violation' });
    expect(conversation.outcome()).toMatchObject({
      action: { type: 'take_message' },
      cause: 'guard',
      verdict: { verdict: 'handoff', reason: 'policy_violation' },
    });
    expect(llm.requests).toHaveLength(0); // Nothing reached the model after the monitor failed.
    expect(await turn(conversation, 'Still there?')).toEqual([]);

    // A monitor that throws only on the reply: the model's reply is not spoken.
    const replyBroken: ConversationMonitor = {
      observe(event) {
        if (event.type === 'reply') throw new Error('the monitor is down');
        return undefined;
      },
    };
    const second = await start({ monitor: replyBroken, llm: scriptedLlm([say('A reply nobody checked.')]) });
    expect(replies(await turn(second, 'Hi there.'))).toEqual([LINES.handoff]);
    expect(second.outcome()?.action.type).toBe('take_message');

    // A monitor that throws on a silence check: the conversation ends from `tick` with the same line.
    const clock = fakeClock();
    const silenceBroken: ConversationMonitor = {
      observe(event) {
        if (event.type === 'silence') throw new Error('the monitor is down');
        return undefined;
      },
    };
    const third = await start({ monitor: silenceBroken, clock });
    clock.advance(10);
    expect(third.tick()).toEqual({ verdict: 'handoff', reason: 'policy_violation' });
    expect(third.outcome()).toMatchObject({ action: { type: 'take_message' }, finalLine: LINES.handoff });
  });

  it('a slow monitor does not outlast the limits', async () => {
    // The monitor is synchronous; one that takes a minute still cannot keep the call past its duration.
    const clock = fakeClock();
    const slow: ConversationMonitor = {
      observe() {
        clock.advance(60_000);
        return undefined;
      },
    };
    const conversation = await start({
      monitor: slow,
      clock,
      limits: limits({ maxDurationMs: 90_000, maxSilenceMs: 600_000 }),
    });
    expect(replies(await turn(conversation, 'Hi there.'))).toEqual(['Hello.']);
    expect(conversation.tick()).toEqual({ verdict: 'end', reason: 'limit_duration' });
    expect(conversation.outcome()).toMatchObject({ action: { type: 'take_message' }, cause: 'limit' });
  });

  it('a closing verdict wins over a redirect on the same turn', async () => {
    const both: ConversationMonitor = {
      observe: (event) =>
        event.type === 'turn'
          ? { verdict: 'refuse', reason: 'loop_detected' }
          : event.type === 'dtmf'
            ? { verdict: 'handoff', reason: 'limit_dtmf' }
            : undefined,
    };
    const conversation = await start({ monitor: both });
    const events: unknown[] = [];
    const dtmf = {
      ...partyTurn('x'),
      modality: 'dtmf' as const,
      parts: [{ type: 'dtmf' as const, digits: '1', origin: 'party' as const }],
    };
    for await (const event of conversation.handler(dtmf, new AbortController().signal)) events.push(event);
    expect(conversation.outcome()).toMatchObject({ verdict: { verdict: 'handoff', reason: 'limit_dtmf' } });
  });

  it('observes every turn', async () => {
    const seen: MonitorEvent[] = [];
    const records: VerdictRecord[] = [];
    const clock = fakeClock();
    const inner = createDeterministicMonitor({
      limits: limits({ maxRepeatedReplies: 3 }),
      clock,
      sink: { record: (entry) => records.push(entry) },
    });
    const spy: ConversationMonitor = {
      observe(event) {
        seen.push(event);
        return inner.observe(event);
      },
    };
    const llm = scriptedLlm([say('One.'), say('Two.'), say('Banana.'), say('Banana.'), say('Banana.')]);
    const conversation = await start({ monitor: spy, llm, clock });

    const heard: string[] = [];
    for (const line of ['First thing.', 'Second thing.', 'Say banana.', 'Again please.', 'And again.']) {
      heard.push(...replies(await turn(conversation, line)));
    }
    // Every turn and every reply went through the monitor, in order.
    expect(seen.map((e) => e.type)).toEqual([
      'turn',
      'reply',
      'turn',
      'reply',
      'turn',
      'reply',
      'turn',
      'reply',
      'turn',
      'reply',
    ]);
    expect(seen.every((e) => e.sessionId === conversation.sessionId)).toBe(true);
    // The second "Banana." was swapped for the redirect line; the third handed off.
    expect(heard).toEqual(['One.', 'Two.', 'Banana.', LINES.refusal, LINES.handoff]);
    expect(conversation.outcome()).toMatchObject({
      action: { type: 'take_message' },
      cause: 'guard',
      verdict: { verdict: 'handoff', reason: 'loop_detected' },
    });
    expect(records.map((r) => r.verdict)).toEqual(['refuse', 'handoff']);
  });
});
