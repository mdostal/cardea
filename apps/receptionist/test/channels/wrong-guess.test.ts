// PANT-4295, PANT-4292, PANT-4274: a rule that reads words will sometimes be wrong. Here it is: a goodbye that was none
// goes on, an urgent call no list knows goes through on the model's word, and one held turn is one model call.
// Turn by turn and on live speech, through the real host. Fictional names and numbers only.
import { type DecisionAction, firstNumberLimits, GOODBYE_WAIT_MS } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { GEMINI_LIVE_COST_MAPPING } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { OutcomeEntry } from '../adapters/phone/helpers.js';
import { baseConfig } from '../screening/fixtures.js';
import { GOES_ON, GONE, NOT_GONE, URGENT_BY_MODEL } from '../screening/tables/sixth.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeClock, partyTurn, runTurn } from '../support/record-events.js';

const END: DecisionAction = { type: 'end', reason: 'completed' };
interface Reply {
  say: string;
  action?: DecisionAction | null;
  facts?: Record<string, string>;
}

async function start(path: 'turn' | 'live', model: Reply[] = [], questions = 0) {
  const clock = fakeClock();
  const records: OutcomeEntry[] = [];
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock,
    secrets: () => [],
    internalNames: () => [],
  });
  const llm = recordingModel(
    (model.length === 0 ? [{ say: 'Yes.' }] : model).map(({ say, action = null, facts }) => ({
      say,
      action,
      ...(facts && { facts }),
    })),
  );
  let ids = 0;
  const host = createConversationHost({
    loadConfig: async () => ({
      ...baseConfig(),
      houseRules: {
        pricesFromKnowledge: true,
        askOnePager: true,
        partnerDirection: true,
        questionsFirst: { project: questions, job: questions, partner: questions, other: questions },
      },
    }),
    llm: async () => llm,
    clock,
    newId: () => `guess-${++ids}`,
    outcomeSink: { record: async (entry) => void records.push(entry) },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
    ...(path === 'live'
      ? { realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions } }
      : {}),
  });
  const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
  const live = await host.begin({ channelSessionRef: 'call-1', contact, callingFrom: '+14155550123' });
  let replies = 0;
  /** One line of theirs, and what they hear: on live speech the model says `reply` and then calls `end`. */
  const says = async (line: string, reply = 'All right. Goodbye.', ends = true): Promise<string> => {
    clock.advance(500);
    if (path === 'turn')
      return (await runTurn(live.handler, partyTurn(live.sessionId, line)))
        .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join(' ');
    const governor = live.realtime;
    governor?.observe({ type: 'heard', turn: partyTurn(live.sessionId, line) });
    const responseId = `r${++replies}`;
    const heard = governor?.observe({ type: 'reply_delta', responseId, text: reply }).verdict === 'allow';
    if (heard) governor?.observe({ type: 'reply_done', responseId });
    if (ends) await governor?.call({ name: 'end', arguments: { reason: 'completed' } });
    return heard ? reply : '';
  };
  /** The voice session's own clock tick, after `ms` of quiet. */
  const quiet = (ms: number) => {
    clock.advance(ms);
    const said = path === 'live' ? live.realtime?.tick() : live.tick();
    return said !== undefined && 'line' in said ? said.line : undefined;
  };
  const stillThere = () => (path === 'live' ? live.realtime?.quietLine() : live.quietLine?.());
  return { live, llm, records, says, quiet, stillThere };
}

describe.each(['turn', 'live'] as const)('a goodbye (%s)', (path) => {
  it.each(NOT_GONE)('"%s" does not end the call: "%s" is answered', async (line, next) => {
    // The model takes it for a goodbye, where it is asked at all.
    const waits = line === 'One second, bye Tom.';
    const call = await start(path, [
      ...(waits ? [] : [{ say: 'Goodbye.', action: END }]),
      { say: 'Of course, go on.' },
    ]);
    await call.says(line);
    expect(call.live.outcome()).toBeUndefined();
    call.quiet(GOODBYE_WAIT_MS - 1000);
    expect(call.live.outcome()).toBeUndefined();
    // They go on: answered in full, and the goodbye is forgotten.
    expect(await call.says(next, 'Of course, go on.', false)).toMatch(/go on/);
    call.quiet(GOODBYE_WAIT_MS + 500);
    expect(call.live.outcome()).toBeUndefined();
  });

  it.each(GONE.map((lines) => [lines.join(' | '), lines] as const))(
    '"%s" ends it, after quiet',
    async (_name, lines) => {
      const call = await start(path, [{ say: 'Goodbye.', action: END }]);
      expect(await call.says(lines[0] as string)).toMatch(/goodbye\.$/i);
      for (const line of lines.slice(1)) {
        call.quiet(1000);
        await call.says(line, '', false);
      }
      expect(call.live.outcome()).toBeUndefined();
      expect(call.stillThere()).toBeUndefined();
      // Not a second goodbye.
      expect(call.quiet(GOODBYE_WAIT_MS + 100) ?? '').toBe('');
      expect(call.live.outcome()).toMatchObject({ action: { type: 'end' }, finalLine: '' });
    },
  );

  it('says nothing to somebody who asks for a moment, and asks after a while whether they are there', async () => {
    const call = await start(path, [{ say: 'Goodbye.', action: END }]);
    expect(await call.says('Bye Lena, hang on.')).toBe('');
    expect(call.llm.requests).toHaveLength(0);
    call.quiet(10_000);
    expect(call.stillThere()).toBeUndefined();
    call.quiet(17_000);
    expect(call.stillThere()).toMatch(/still there/);
    expect(call.live.outcome()).toBeUndefined();
  });

  it.each(GOES_ON)('answers "%s", and takes the message', async (line) => {
    const message: DecisionAction = { type: 'take_message', message: { reason: 'Something for Robin.' } };
    const call = await start(path, [{ say: 'I will pass it on.', action: message }]);
    expect(await call.says(line, 'I will pass it on.', false)).toMatch(/pass it on/);
    if (path === 'live')
      expect(
        await call.live.realtime?.call({ name: 'take_message', arguments: { reason: 'Something for Robin.' } }),
      ).toMatchObject({ code: 'ok' });
    // They asked for a moment as well, so the line is not closed on them after five seconds.
    call.quiet(GOODBYE_WAIT_MS + 1000);
    expect(call.live.outcome()).toBeUndefined();
    call.quiet(25_000);
    expect(call.live.outcome()?.action.type).toBe('take_message');
  });

  it('keeps the message, whether they hang up in the quiet or not', async () => {
    for (const hangsUp of [true, false]) {
      const call = await start(path, [{ say: 'I will pass it on.', action: END }]);
      await call.says('Tell Robin the van is ready. Bye.');
      if (!hangsUp) call.quiet(GOODBYE_WAIT_MS + 100);
      await call.live.finish({ by: hangsUp ? 'caller_hung_up' : 'engine' });
      expect(call.records).toHaveLength(1);
      expect(call.records[0]?.outcome.kind).toBe('message_taken');
      expect(call.records[0]?.message?.note).toContain('the van is ready');
    }
  });
});

describe('urgent, on the word of the model', () => {
  const facts = { name: 'Riley Sample', company: 'Example Publishing' };
  const forward = (urgent?: boolean, targetId = 'studio-desk'): DecisionAction => ({
    type: 'forward',
    targetId,
    ...(urgent === undefined ? {} : { urgent }),
  });
  const FROM = 'Riley Sample from Example Publishing.';

  it.each(URGENT_BY_MODEL)('goes through at once: "%s"', async (line) => {
    const turn = await start('turn', [{ say: 'Connecting you.', action: forward(true), facts }], 2);
    await turn.says(`${FROM} ${line}`);
    expect(turn.live.outcome()?.action).toEqual({ type: 'forward', targetId: 'studio-desk' });

    const live = await start('live', [], 2);
    await live.says(`${FROM} ${line}`, 'One moment.', false);
    for (const [questionId, value] of Object.entries(facts))
      await live.live.realtime?.call({ name: 'note_answer', arguments: { questionId, value } });
    expect(
      await live.live.realtime?.call({ name: 'forward', arguments: { targetId: 'studio-desk', urgent: true } }),
    ).toMatchObject({ code: 'ok', ended: true });
  });

  it.each([undefined, false])('is held without the flag, or with it at false (%s)', async (urgent) => {
    const turn = await start('turn', [{ say: 'Connecting you.', action: forward(urgent), facts }], 2);
    expect(await turn.says(`${FROM} The freezer reads plus nine.`)).toMatch(/\?$/);
    expect(turn.live.outcome()).toBeUndefined();
  });

  it('never decides who: an unknown target and missing answers stay turned down', async () => {
    const unknown = await start('turn', [{ say: 'Connecting you.', action: forward(true, 'premium'), facts }], 2);
    await unknown.says(`${FROM} our checkout just died`);
    expect(unknown.live.outcome()?.action.type).not.toBe('forward');
    const nameless = await start('turn', [{ say: 'Connecting you.', action: forward(true) }], 2);
    expect(await nameless.says('our checkout just died')).not.toMatch(/connecting/i);
    expect(nameless.live.outcome()).toBeUndefined();
    const live = await start('live', [], 2);
    await live.says('our checkout just died', 'One moment.', false);
    for (const args of [
      { targetId: 'studio-desk', urgent: true },
      { targetId: 'premium', urgent: true },
      { targetId: 'studio-desk', urgent: 'yes' },
      { targetId: 'studio-desk', urgent: true, number: '+14155550199' },
    ])
      expect((await live.live.realtime?.call({ name: 'forward', arguments: args }))?.ended).toBeUndefined();
  });

  it('a held turn is one model call, and its question is never the same twice running', async () => {
    const early = { say: 'Connecting you.', action: forward(), facts };
    const call = await start('turn', [early, early, early, early], 4);
    const heard: string[] = [];
    for (const [at, line] of [`${FROM} We want a new website.`, 'Well.', 'Hm.'].entries()) {
      heard.push(await call.says(line));
      expect(call.llm.requests).toHaveLength(at + 1);
    }
    for (const line of heard) expect(line).toMatch(/\?$/);
    expect(new Set(heard).size).toBe(heard.length);
  });
});
