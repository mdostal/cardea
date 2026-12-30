// PANT-4295: a caller says goodbye and hangs up. They are asked nothing more, and the message is stored with the
// number the call came from; with a word that there is none when it was withheld. Fictional numbers only.
import { firstNumberLimits, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createConversationHost, NO_NUMBER_NOTE } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { OutcomeEntry } from '../adapters/phone/helpers.js';
import { baseConfig } from '../screening/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeClock, partyTurn, runTurn } from '../support/record-events.js';

const FROM = '+14155550123';
const say = (text: string, action: TurnDecision['action'] = null): TurnDecision => ({ say: text, action });
const take = say('Thank you, I will pass it on.', {
  type: 'take_message',
  message: { callerName: 'Riley Sample', reason: 'the van is ready' },
});

async function call(
  lines: string[],
  model: TurnDecision[],
  { from = FROM as string | null, mode = 'screen' as 'screen' | 'message_only' } = {},
) {
  const clock = fakeClock();
  const records: OutcomeEntry[] = [];
  let ids = 0;
  const safety = createSafetyFactories({ limits: firstNumberLimits, clock, secrets: () => [] });
  const llm = recordingModel(model);
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => `goodbye-${++ids}`,
    outcomeSink: { record: async (entry) => void records.push(entry) },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
  });
  const live = await host.begin({
    channelSessionRef: 'call-1',
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    mode,
    callingFrom: from,
  });
  const said: string[] = [];
  for (const line of lines) {
    clock.advance(3000);
    said.push(
      (await runTurn(live.handler, partyTurn(live.sessionId, line)))
        .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join(' '),
    );
  }
  const messageLeft = live.messageLeft?.();
  await live.finish({ by: 'caller_hung_up' });
  return { said, record: records[0], messageLeft, requests: llm.requests };
}

describe('a caller who says goodbye', () => {
  const asks = say('How can they reach you?');

  it('hears a goodbye and no question, and the message has the number they called from', async () => {
    const { said, record, requests } = await call(
      ['Riley Sample here, please tell Robin the van is ready.', 'It is all in the paperwork. Thanks, goodbye.'],
      [asks, take],
    );
    expect(said[1]).toBe('Thank you, I will pass it on. Goodbye.');
    expect(record?.outcome.kind).toBe('message_taken');
    expect(record?.message).toMatchObject({ callbackNumber: FROM, reason: 'the van is ready' });
    // The model is never told the number (D157), nor is it in the summary a later call may read.
    expect(JSON.stringify(requests)).not.toContain('4155550123');
    expect(record?.summary).not.toContain('4155550123');
  });

  it('leaves a message when the model only says goodbye', async () => {
    const { said, record } = await call(
      ['Please tell Robin the van is ready. Bye.'],
      [say('Will do. Is there anything else?')],
    );
    expect(said).toEqual(['Will do. Goodbye.']);
    expect(record?.message).toMatchObject({ callbackNumber: FROM });
    expect(record?.message?.note).toContain('the van is ready');
  });

  it('keeps the message when the model answers the goodbye by ending the call', async () => {
    const { said, record } = await call(
      ['Please tell Robin the van is ready for pickup.', 'Thanks, bye.'],
      [say('I will pass that on.'), say('Goodbye.', { type: 'end', reason: 'completed' })],
    );
    expect(said[1]).toBe('Goodbye.');
    expect(record?.outcome.kind).toBe('message_taken');
    expect(record?.message).toMatchObject({ callbackNumber: FROM });
    expect(record?.message?.note).toContain('the van is ready for pickup');
  });

  it('is asked how to reach them when they did not say goodbye, and hanging up over it keeps the message', async () => {
    const { said, record } = await call(['Riley here, the van is ready for Robin.', 'That is all.'], [asks, take]);
    expect(said[1]).toMatch(/reach you/);
    expect(record?.message).toMatchObject({ callbackNumber: FROM, reason: 'the van is ready' });
  });

  it('with a withheld number leaves a message that says so', async () => {
    const { record } = await call(['Tell Robin the van is ready. Bye.'], [take], { from: null });
    expect(record?.message?.callbackNumber).toBeUndefined();
    expect(record?.message?.note).toContain(NO_NUMBER_NOTE);
  });

  it('keeps the number they gave themselves', async () => {
    const { record } = await call(['Tell Robin to ring 202 555 0147, the van is ready. Bye.'], [take]);
    expect(record?.message?.callbackNumber).toBe('202 555 0147');
  });

  it.each([
    ['Hi.', 'Oh, sorry, wrong number. Bye.'],
    ['Hello.', 'Bye.'],
  ])('leaves nothing after "%s"', async (...lines) => {
    const { record } = await call(lines, [say('This is Example Studio.'), say('Goodbye.')]);
    expect(record?.outcome.kind).toBe('ended');
  });

  it('after a put-through nobody took, the message has their words, and the number once it is stored', async () => {
    const { said, messageLeft, record } = await call(['Tell Robin the van is ready. Bye.'], [asks], {
      mode: 'message_only',
    });
    expect(said).toEqual(['Goodbye.']);
    expect(messageLeft?.note).toContain('Tell Robin the van is ready.');
    // Not before the summary is written: a model may write it (D157).
    expect(messageLeft?.callbackNumber).toBeUndefined();
    expect(record?.message).toMatchObject({ callbackNumber: FROM });
  });

  it('is not leaving in the middle of a sentence', async () => {
    const { said } = await call(['Before I say goodbye, one question.'], [say('Of course, go ahead.')]);
    expect(said).toEqual(['Of course, go ahead.']);
  });
});
