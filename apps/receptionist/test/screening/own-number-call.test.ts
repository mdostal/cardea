// PANT-4152, through a whole conversation: "the number I called from is the best one" puts the real number into the
// message, said back digit by digit once, and nobody is asked for it again. A hidden number is asked for. The model
// is told no number but the one in that spoken line. Fictional numbers only.
import { firstNumberLimits, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createConversationHost } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { OutcomeEntry } from '../adapters/phone/helpers.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeClock, partyTurn, runTurn } from '../support/record-events.js';
import { baseConfig } from './fixtures.js';

const FROM = '+14155550123';
const BACK = '4 1 5, 5 5 5, 0 1 2 3';
const say = (text: string, action: TurnDecision['action'] = null): TurnDecision => ({ say: text, action });
const take = say('Thank you, I will pass it on. Goodbye.', {
  type: 'take_message',
  message: { callerName: 'Riley Sample', reason: 'the van is ready' },
});

async function talk(from: string | null, model: TurnDecision[], lines: string[]) {
  const clock = fakeClock();
  const records: OutcomeEntry[] = [];
  const llm = recordingModel(model);
  let ids = 0;
  const safety = createSafetyFactories({ limits: firstNumberLimits, clock, secrets: () => [] });
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => `own-number-${++ids}`,
    outcomeSink: {
      async record(entry) {
        records.push(entry);
      },
    },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
  });
  const live = await host.begin({
    channelSessionRef: 'call-1',
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    mode: 'message_only',
    callingFrom: from,
  });
  const said: string[] = [];
  for (const line of lines) {
    clock.advance(3000);
    said.push(JSON.stringify(await runTurn(live.handler, partyTurn(live.sessionId, line))));
  }
  const left = live.messageLeft?.();
  await live.finish({ by: 'engine' });
  return { said, left, records, requests: llm.requests };
}

describe('the number the caller is calling from', () => {
  it('is in the message, said back once, and the model hears of it only in that line', async () => {
    const call = await talk(
      FROM,
      [say('What is the best number to reach you on?'), say('Anything else I should pass on?'), take],
      ['The van is ready.', 'The number I am calling from is the best one.', 'No, that is all.'],
    );
    expect(call.said[1]).toContain(BACK);
    expect(call.said[2]).not.toContain(BACK);
    expect(call.left).toMatchObject({ callbackNumber: FROM, callerName: 'Riley Sample' });
    expect(JSON.stringify(call.requests.slice(0, 2))).not.toMatch(/0 1 2 3|4155550123/);
  });

  it('is said back before the goodbye when the message is taken at once', async () => {
    const call = await talk(FROM, [take, take], ['Tell them the van is ready. This number is best.', 'No, thanks.']);
    expect(call.said[0]).toContain(BACK);
    expect(call.left).toMatchObject({ callbackNumber: FROM });
  });

  it('is asked for when it is hidden', async () => {
    const call = await talk(null, [say('Thank you.')], ['The van is ready. The number I called from is the best one.']);
    expect(call.said[0]).toContain('What number should I write down?');
  });
});
