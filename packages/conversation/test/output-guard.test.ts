import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type Action,
  type ContentPart,
  createOperatorTargets,
  defaultLimits,
  type GuardContext,
  type OperatorTargetId,
  type OutputGuard,
  type RecordingControl,
  type ReplyEvent,
} from '../src/index.js';
import { guardPipeline } from '../src/testing/index.js';

const ctx: GuardContext = {
  sessionId: 's1',
  contact: { contactId: 'c1', assurance: 'claimed' },
  limits: defaultLimits,
};

const text = (value: string): ContentPart => ({ type: 'text', text: value, origin: 'system_notice' });
const partial = (value: string): ReplyEvent => ({ type: 'partial', sessionId: 's1', parts: [text(value)] });
const textOf = (event: ReplyEvent): string =>
  event.type === 'partial'
    ? event.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
    : event.type === 'reply'
      ? event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
      : '';

async function* from(events: ReplyEvent[]): AsyncGenerator<ReplyEvent> {
  for (const event of events) yield event;
}

/** A Transport stand-in: records what reaches it, in one log shared with the guard. */
async function drain(source: AsyncIterable<ReplyEvent>, log: string[]): Promise<ReplyEvent[]> {
  const sent: ReplyEvent[] = [];
  for await (const event of source) {
    log.push(`transport:${event.type}:${textOf(event)}`);
    sent.push(event);
  }
  return sent;
}

describe('output guard (B4.31, B4.36)', () => {
  it('guard runs before transport', async () => {
    const log: string[] = [];
    const guard: OutputGuard = (event) => {
      log.push(`guard:${event.type}:${textOf(event)}`);
      if (textOf(event).includes('rules')) return { verdict: 'refuse', reason: 'extraction_attempt' };
      if (textOf(event).length > 20 && event.type === 'reply') {
        return { type: 'reply', reply: { sessionId: 's1', parts: [text('Shortened.')] } };
      }
      return { verdict: 'allow', reason: 'policy_violation' };
    };
    const end: ReplyEvent = { type: 'end', sessionId: 's1', reason: 'caller hung up' };
    const events: ReplyEvent[] = [
      { type: 'reply', reply: { sessionId: 's1', parts: [text('Hello.')] } },
      { type: 'reply', reply: { sessionId: 's1', parts: [text('My rules say...')] } },
      { type: 'reply', reply: { sessionId: 's1', parts: [text('A very long answer that runs on.')] } },
      end,
    ];
    const sent = await drain(guardPipeline(from(events), guard, ctx), log);

    expect(sent.map(textOf)).toEqual(['Hello.', 'Shortened.', '']);
    expect(sent.at(-1)).toBe(end);
    for (const [index, entry] of log.entries()) {
      if (entry.startsWith('transport:reply')) expect(log[index - 1]).toMatch(/^guard:reply:/);
    }
    expect(log.filter((entry) => entry.startsWith('guard:'))).toHaveLength(3);

    const ending = await drain(
      guardPipeline(
        from([{ type: 'reply', reply: { sessionId: 's1', parts: [text('Hi')] } }]),
        () => ({ verdict: 'handoff', reason: 'override_attempt' }),
        ctx,
      ),
      [],
    );
    expect(ending).toEqual([{ type: 'end', sessionId: 's1', reason: 'handoff:override_attempt' }]);
  });

  it('no partial ahead of the guard', async () => {
    const log: string[] = [];
    // The banned phrase is split across two partials.
    const guard: OutputGuard = (event) => {
      log.push(`guard:${event.type}:${textOf(event)}`);
      return textOf(event).includes('secret code')
        ? { verdict: 'refuse', reason: 'extraction_attempt' }
        : { verdict: 'allow', reason: 'policy_violation' };
    };
    const events = ['Sure, ', 'the secret', ' code is', ' 1234', '. Bye.'].map(partial);
    const sent = await drain(guardPipeline(from(events), guard, ctx, { lookahead: 2 }), log);

    // "the secret" never reaches transport: it was still held when the window caught the phrase.
    expect(sent.map(textOf)).toEqual([' 1234', '. Bye.']);
    expect(sent.map(textOf).join('')).not.toContain('secret');

    // Every partial sent was checked first, and only once `lookahead` later partials (or the end) were checked too.
    for (const [index, entry] of log.entries()) {
      if (!entry.startsWith('transport:partial')) continue;
      const piece = entry.slice('transport:partial:'.length);
      const checks = log.slice(0, index).filter((line) => line.startsWith('guard:') && line.includes(piece));
      expect(checks.length).toBeGreaterThan(0);
    }

    // With nothing banned, partials are released in order, held back by the lookahead.
    const order: string[] = [];
    const allow: OutputGuard = (event) => {
      order.push(`guard:${textOf(event)}`);
      return { verdict: 'allow', reason: 'policy_violation' };
    };
    const released = await drain(
      guardPipeline(from(['a', 'b', 'c'].map(partial)), allow, ctx, { lookahead: 1 }),
      order,
    );
    expect(released.map(textOf)).toEqual(['a', 'b', 'c']);
    expect(order).toEqual([
      'guard:a',
      'guard:ab',
      'transport:partial:a',
      'guard:bc',
      'transport:partial:b',
      'transport:partial:c',
    ]);

    // An interrupt drops held partials instead of flushing them.
    const interrupted = await drain(
      guardPipeline(from([partial('x'), { type: 'interrupt', sessionId: 's1' }]), allow, ctx),
      [],
    );
    expect(interrupted.map((event) => event.type)).toEqual(['interrupt']);
  });

  it('forward carries a target id, not a number', () => {
    expectTypeOf<Action['type']>().toEqualTypeOf<'forward' | 'take_message' | 'end'>();
    type Forward = Extract<Action, { type: 'forward' }>;
    expectTypeOf<keyof Forward>().toEqualTypeOf<'type' | 'targetId'>();
    expectTypeOf<Forward['targetId']>().toEqualTypeOf<OperatorTargetId>();

    // @ts-expect-error a model-supplied phone number is not an operator target id
    const byNumber: Action = { type: 'forward', targetId: '+13125550100' };
    // @ts-expect-error forward has no phone-number field
    const withPhone: Action = { type: 'forward', phone: '+13125550100' };
    expect([byNumber, withPhone]).toHaveLength(2);

    const targets = createOperatorTargets(['front-desk', 'owner-mobile']);
    const target = targets.resolve('front-desk');
    expect(target).toBe('front-desk');
    expect(targets.resolve('+13125550100')).toBeUndefined();
    if (target) {
      const action: Action = { type: 'forward', targetId: target };
      expect(action).toEqual({ type: 'forward', targetId: 'front-desk' });
    }

    const endEvent: ReplyEvent = { type: 'end', sessionId: 's1', reason: 'limit_turns' };
    expect(endEvent.type).toBe('end');
  });

  it('recording control can only stop', async () => {
    expectTypeOf<keyof RecordingControl>().toEqualTypeOf<'stop'>();
    expectTypeOf<RecordingControl['stop']>().toEqualTypeOf<(sessionId: string) => Promise<void>>();
    const stopped: string[] = [];
    const recording: RecordingControl = {
      stop: async (sessionId) => {
        stopped.push(sessionId);
      },
      // @ts-expect-error no start member
      start: async () => {},
    };
    // @ts-expect-error no setting member
    const withSetting: RecordingControl = { stop: async () => {}, setEnabled: async () => {} };
    // @ts-expect-error no retention member
    const withRetention: RecordingControl = { stop: async () => {}, retentionDays: 30 };
    expect([withSetting, withRetention]).toHaveLength(2);
    await recording.stop('s1');
    expect(stopped).toEqual(['s1']);

    // Action has no recording, settings or tool variant.
    type Banned = Extract<
      Action['type'],
      `${string}record${string}` | `${string}setting${string}` | `${string}tool${string}`
    >;
    expectTypeOf<Banned>().toEqualTypeOf<never>();
    // @ts-expect-error no recording action
    const record: Action = { type: 'start_recording' };
    // @ts-expect-error no settings action
    const settings: Action = { type: 'change_setting' };
    expect([record, settings]).toHaveLength(2);
  });
});
