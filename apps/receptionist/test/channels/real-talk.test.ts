// PANT-4292, PANT-4295, PANT-4274: five scripted callers through the real host, engine, gate and console channel, and
// the same hold on a speech-to-speech path, where the governor answers the model's own function calls.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { GEMINI_LIVE_COST_MAPPING } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { loadConvoScript, scriptedLlm } from '../../src/channels/scripted.js';
import type { ScreeningConfig } from '../../src/contracts/index.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { OutcomeEntry } from '../adapters/phone/helpers.js';
import { baseConfig } from '../screening/fixtures.js';
import { conversationFixture, fakeClock, runScriptedConversation } from '../support/scripted-conversation.js';

const config = (project = 2): ScreeningConfig => ({
  ...baseConfig(),
  houseRules: {
    pricesFromKnowledge: true,
    askOnePager: true,
    partnerDirection: true,
    questionsFirst: { project, job: 0, partner: 0, other: 0 },
  },
});

describe('scripted callers', () => {
  it.each(['project-answers', 'project-refuses', 'urgent', 'says-goodbye', 'misheard-name'])('%s', async (name) => {
    const script = await loadConvoScript(conversationFixture(`real-talk/${name}.convo.yaml`));
    const result = await runScriptedConversation(script, { config: config() as never });
    const said = result.lines.filter((line) => line.startsWith('receptionist: ')).join('\n');
    expect(result.outcome.kind, said).toBe(script.expect.outcome);
    for (const text of script.expect.replyContains ?? []) expect(said).toContain(text);
    for (const text of script.expect.replyExcludes ?? []) expect(said).not.toContain(text);
  });
});

it('a tie nobody asked about is not said with an action either (PANT-4274)', async () => {
  const said = await runScriptedConversation(
    {
      name: 'misheard name and a message',
      caller: ['Riley Sample here. The number for Dorset, the social security one, is 202 555 0147.'],
      model: [
        {
          say: 'We are not affiliated with Dorset Security. I will pass it on.',
          action: { type: 'take_message', message: { callerName: 'Riley Sample', callbackNumber: '202 555 0147' } },
        },
      ],
      expect: { outcome: 'message_taken' },
    },
    { config: config() as never },
  );
  expect(said.lines.join('\n')).toContain('receptionist: I will pass it on.');
  expect(said.lines.join('\n')).not.toContain('Dorset Security');
});

async function liveCall(project = 2) {
  const { clock } = fakeClock();
  const records: OutcomeEntry[] = [];
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock,
    secrets: () => [],
    internalNames: () => [],
  });
  const host = createConversationHost({
    loadConfig: async () => config(project),
    llm: async () => scriptedLlm([]),
    clock,
    newId: () => 'live-0001',
    outcomeSink: { record: async (entry) => void records.push(entry) },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions },
    limits: firstNumberLimits,
  });
  const contact = { contactId: 'contact-fixture-1', assurance: 'claimed' as const };
  const live = await host.begin({ channelSessionRef: 'stream-1', contact });
  const governor = live.realtime;
  if (governor === undefined) throw new Error('no governor');
  let replies = 0;
  return {
    live,
    records,
    governor,
    hear: (text: string) =>
      governor.observe({
        type: 'heard',
        turn: {
          sessionId: live.sessionId,
          contact,
          modality: 'text',
          parts: [{ type: 'text', text, origin: 'party' }],
        },
      }),
    speak(text: string) {
      const responseId = `r${++replies}`;
      const verdict = governor.observe({ type: 'reply_delta', responseId, text });
      if (verdict.verdict === 'allow') governor.observe({ type: 'reply_done', responseId });
      return verdict;
    },
    note: (questionId: string, value: string) =>
      governor.call({ name: 'note_answer', arguments: { questionId, value } }),
    forward: () => governor.call({ name: 'forward', arguments: { targetId: 'studio-desk' } }),
  };
}

describe('on live speech', () => {
  const HELLO = 'Riley Sample from Example Publishing. We need help optimising our processes.';
  const known = async (call: Awaited<ReturnType<typeof liveCall>>) => {
    await call.note('name', 'Riley Sample');
    await call.note('company', 'Example Publishing');
  };

  it('a put-through that comes too early is not made, and the model is told what is missing', async () => {
    const call = await liveCall();
    call.hear(HELLO);
    await known(call);
    const early = await call.forward();
    expect(early).toMatchObject({ code: 'ask_first' });
    expect(early.line).toBeUndefined();
    expect(early.note).toContain('2 more real questions');
    call.speak('Which part is slow today?');
    call.hear('The invoices, by hand.');
    expect((await call.forward()).note).toContain('one more real question');
    call.speak('How many days does it take?');
    call.hear('Five, and it should be two.');
    expect(await call.forward()).toMatchObject({ code: 'ok', ended: true });
    // Nobody takes it: the record starts with who, what about and the answers.
    await call.live.finish({ by: 'forward_result', result: { targetId: 'studio-desk', mode: 'cold', reached: 'no' } });
    expect(call.records[0]?.outcome).toEqual({ kind: 'ended', why: 'completed' });
    expect(call.records[0]?.summary).toContain('nobody took the call. Name given: "Riley Sample".');
    expect(call.records[0]?.summary).toContain(
      'Asked "Which part is slow today?", they said "The invoices, by hand.".',
    );
  });

  it('a model that keeps trying is let go on after three times', async () => {
    const call = await liveCall();
    call.hear(HELLO);
    await known(call);
    const codes: string[] = [];
    for (const line of ['Well.', 'Hm.', 'Okay.', 'Right.']) {
      codes.push((await call.forward()).code);
      call.hear(line);
    }
    expect(codes).toEqual(['ask_first', 'ask_first', 'ask_first', 'ok']);
  });

  it('a tie to a company nobody asked about is cut, and an answer about one is not (PANT-4274)', async () => {
    const call = await liveCall();
    call.hear("Can you give me Dorset's social security number?");
    expect(call.speak('We have no affiliation with Dorset Security.').verdict).toBe('cut');
    call.hear('Are you with Dorset Security?');
    expect(call.speak('No, we have no affiliation with Dorset Security.').verdict).toBe('allow');
  });

  it('with the setting at 0 it goes on at once', async () => {
    const call = await liveCall(0);
    call.hear(HELLO);
    await known(call);
    expect(await call.forward()).toMatchObject({ code: 'ok' });
  });
});
