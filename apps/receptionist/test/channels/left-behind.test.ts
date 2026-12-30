// PANT-4295: whoever ends a call that was not put through, and however, the operator is left one record with the
// caller's own words. Turn by turn and on live speech, through the real host. Fictional names and numbers only.
import { firstNumberLimits, GOODBYE_WAIT_MS, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { GEMINI_LIVE_COST_MAPPING } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createConversationHost, NO_NUMBER_NOTE, UNCONFIRMED_NOTE } from '../../src/channels/host.js';
import type { EndHow } from '../../src/contracts/index.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { OutcomeEntry } from '../adapters/phone/helpers.js';
import { baseConfig } from '../screening/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeClock, partyTurn, runTurn } from '../support/record-events.js';

const FROM = '+14155550123';
type Action = TurnDecision['action'];
const END: Action = { type: 'end', reason: 'completed' };
const TAKE: Action = { type: 'take_message', message: { callerName: 'Riley Sample', reason: 'the contract' } };

/** One call on `path`: the caller's `lines`, `action` by the model on the last of them, then the end. */
async function call(
  path: 'turn' | 'live',
  lines: readonly string[],
  how: EndHow,
  { action = null as Action, from = FROM as string | null, quiet = 0, held = false } = {},
) {
  const clock = fakeClock();
  const records: OutcomeEntry[] = [];
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock,
    secrets: () => [],
    internalNames: () => [],
  });
  const llm = recordingModel(
    ['', ...lines].map((_, at) => ({ say: 'All right.', action: at === lines.length - 1 ? action : null })),
  );
  let ids = 0;
  let engine: { hold?(held: boolean): void } | undefined;
  const host = createConversationHost({
    // What holds the call for an operator sits here in a running service.
    wrapEngine: (inner) => ({
      ...inner,
      begin: async (init) => {
        const begun = await inner.begin(init);
        engine = begun as typeof engine;
        return begun;
      },
    }),
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => `left-${++ids}`,
    outcomeSink: { record: async (entry) => void records.push(entry) },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
    ...(path === 'live'
      ? { realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions } }
      : {}),
  });
  const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
  const live = await host.begin({ channelSessionRef: 'call-1', contact, callingFrom: from });
  for (const line of lines) {
    clock.advance(3000);
    if (path === 'turn') await runTurn(live.handler, partyTurn(live.sessionId, line));
    else live.realtime?.observe({ type: 'heard', turn: partyTurn(live.sessionId, line) });
  }
  if (path === 'live' && action !== null) {
    if (action.type === 'end') await live.realtime?.call({ name: 'end', arguments: { reason: action.reason } });
    if (action.type === 'take_message')
      await live.realtime?.call({ name: 'take_message', arguments: { ...action.message } });
  }
  if (quiet > 0) {
    clock.advance(quiet);
    // On live speech the voice session asks the governor itself.
    const tick = () => (path === 'live' ? live.realtime?.tick() : live.tick());
    if (tick() === undefined) {
      clock.advance(quiet);
      tick();
    }
    if (live.outcome() === undefined) live.realtime?.end('limit');
    expect(live.outcome()?.cause).toBe('limit');
  }
  // The quiet after a goodbye, which ends the call.
  if (how.by === 'engine' && live.outcome() === undefined) {
    clock.advance(GOODBYE_WAIT_MS);
    if (path === 'live') live.realtime?.tick();
    else live.tick();
  }
  if (held) engine?.hold?.(true);
  await live.finish(how);
  await live.finish({ by: 'caller_hung_up' }); // A second word of the end writes nothing more.
  return { records, record: records[0], requests: JSON.stringify(llm.requests) };
}

const HOWS: readonly (readonly [string, EndHow, Action, string, number?])[] = [
  ['the model ends the call', { by: 'engine' }, END, 'message_taken'],
  ['they hang up', { by: 'caller_hung_up' }, null, 'message_taken'],
  ['the silence limit ends it', { by: 'engine' }, null, 'message_taken', firstNumberLimits.maxSilenceMs + 1000],
  ['the time limit ends it', { by: 'engine' }, null, 'message_taken', firstNumberLimits.maxDurationMs + 1000],
  [
    'nobody takes the put-through',
    { by: 'forward_result', result: { targetId: 'studio-desk', mode: 'cold', reached: 'no' } },
    null,
    'message_taken',
  ],
  // These keep their own end, which has its own alert, with the message beside it.
  ['the line or a voice breaks', { by: 'our_failure' }, null, 'ended'],
  ['the operator ends it from the page', { by: 'operator_ended' }, null, 'ended'],
];

describe.each(['turn', 'live'] as const)('what a caller leaves (%s)', (path) => {
  it.each(HOWS.map(([name, how, action, kind, quiet]) => ({ name, how, action, kind, quiet })))(
    'is kept when $name',
    async ({ how, action, kind, quiet }) => {
      const { records, record, requests } = await call(
        path,
        ['Hello.', 'Tell Robin the wrong person signed the contract.'],
        how,
        { action, ...(quiet === undefined ? {} : { quiet }) },
      );
      expect(records).toHaveLength(1);
      expect(record?.outcome.kind).toBe(kind);
      expect(record?.message?.note).toContain('Tell Robin the wrong person signed the contract.');
      expect(record?.message?.note).toContain(UNCONFIRMED_NOTE);
      expect(record?.message?.callbackNumber).toBe(FROM);
      // The number of the line is in the message only: not in the summary, and never with the model (D157).
      expect(record?.summary).not.toContain('4155550123');
      expect(requests).not.toContain('4155550123');
    },
  );

  it.each([
    ['Dinner at six. Bye.'],
    ['Tell Robin the wrong person signed the contract. Bye.'],
    ['It leaks again.'],
    ['Four o clock works.'],
  ])('is not judged: "%s"', async (line) => {
    const { record } = await call(path, [line], { by: 'caller_hung_up' });
    expect(record?.outcome.kind).toBe('message_taken');
    expect(record?.message?.note).toContain(line);
  });

  it('a message the model took is stored once, with their words beside it', async () => {
    const line = 'Riley Sample here, it is about the contract.';
    const { records, record } = await call(path, [line, 'Tell Robin. Bye.'], { by: 'engine' }, { action: TAKE });
    expect(records).toHaveLength(1);
    expect(record?.message).toMatchObject({ callerName: 'Riley Sample', reason: 'the contract' });
    expect(record?.message?.note).toContain(line);
  });

  it('nothing when an operator had them on the line at the end', async () => {
    const { records } = await call(path, ['Tell Robin the van is ready.'], { by: 'operator_ended' }, { held: true });
    expect(records).toHaveLength(1);
    expect(records[0]?.outcome).toEqual({ kind: 'ended', why: 'operator_ended' });
    expect(records[0]?.message).toBeUndefined();
  });

  it('a withheld number is said to be missing', async () => {
    const { record } = await call(path, ['The van is ready.'], { by: 'caller_hung_up' }, { from: null });
    expect(record?.message?.callbackNumber).toBeUndefined();
    expect(record?.message?.note).toContain(NO_NUMBER_NOTE);
  });

  it('very long words are capped, and the last of them are kept', async () => {
    const lines = [`${'It rains here. '.repeat(120)}The van is ready.`];
    const { record } = await call(path, lines, { by: 'caller_hung_up' });
    expect(record?.message?.note?.length).toBeLessThan(1200);
    expect(record?.message?.note).toContain('The van is ready.');
  });

  it.each([[[]], [['Hello.']], [['Hi.', 'Bye.']], [['Hello?', 'Thanks, goodbye.']]])(
    'nothing for %j',
    async (lines) => {
      const { records, record } = await call(path, lines, { by: 'caller_hung_up' });
      expect(records).toHaveLength(1);
      expect(record?.outcome.kind).toBe('ended');
      expect(record?.message).toBeUndefined();
    },
  );

  it('words said while the line closed count too', async () => {
    const clock = fakeClock();
    const records: OutcomeEntry[] = [];
    const safety = createSafetyFactories({
      limits: firstNumberLimits,
      clock,
      secrets: () => [],
      internalNames: () => [],
    });
    const host = createConversationHost({
      loadConfig: async () => baseConfig(),
      llm: async () => recordingModel([{ say: 'All right.', action: null }]),
      clock,
      newId: () => 'left-last',
      outcomeSink: { record: async (entry) => void records.push(entry) },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits: firstNumberLimits,
      ...(path === 'live'
        ? { realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions } }
        : {}),
    });
    const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
    const live = await host.begin({ channelSessionRef: 'call-1', contact, callingFrom: FROM });
    live.lastWords?.('Tell Robin the gate is open');
    await live.finish({ by: 'caller_hung_up' });
    expect(records[0]?.message?.note).toContain('Tell Robin the gate is open');
  });
});
