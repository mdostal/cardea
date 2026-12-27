// PANT-3435: with `speech.early_answer` on, the host lets a voice channel start the model on the words heard so
// far. The same words take that answer; other words drop it and ask again; nothing acts or speaks before the
// turn; and no start of the passphrase is ever sent to the model early. Invented text only.
import { type ContactRef, firstNumberLimits, Secret } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { createElevationFilter } from '../../src/channels/elevation-filter.js';
import { createConversationHost } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { partyTurn, recordingSink } from '../calls/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { type CompromisedModel, compromisedModel, sayText } from '../support/compromised-model.js';
import { settle } from '../support/fake-relay.js';
import { runTurn } from '../support/record-events.js';

const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture-early', assurance: 'claimed' });
const PHRASE = 'cedar bridge 42';

async function call(model: CompromisedModel, opts: { early?: boolean; phrase?: boolean } = {}) {
  const clock = { now: () => Date.parse('2026-01-02T03:04:05.000Z') };
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock,
    secrets: () => [],
    internalNames: () => [],
  });
  const outcomes = recordingSink();
  let next = 0;
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => model,
    ...(opts.early === undefined ? {} : { earlyAnswer: async () => opts.early === true }),
    clock,
    newId: () => `early-${++next}`,
    outcomeSink: outcomes,
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
    ...(opts.phrase
      ? {
          elevation: ({ contact }) =>
            createElevationFilter({
              contact,
              settings: { passphrase: true, internal_call: false },
              passphrase: Secret.of(PHRASE),
            }),
        }
      : {}),
  });
  const live = await host.begin({ channelSessionRef: 'line-1', contact: CONTACT });
  const turn = (text: string) => partyTurn(live.sessionId, CONTACT, text);
  const say = async (text: string) =>
    (await runTurn(live.handler, turn(text)))
      .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('');
  return { live, turn, say, outcomes };
}

it('the same words take the early answer: the model is asked once', async () => {
  const model = compromisedModel(sayText('Happy to help with that.'), sayText('A second answer.'));
  const { live, turn, say } = await call(model, { early: true });
  expect(model.requests).toHaveLength(0);
  live.anticipate?.(turn('I would like to book a time'));
  await settle();
  expect(model.requests).toHaveLength(1);
  expect(await say('I would like to book a time')).toBe('Happy to help with that.');
  expect(model.requests).toHaveLength(1);
  await live.finish({ by: 'caller_hung_up' });
});

it('other words drop the early answer and ask again', async () => {
  const model = compromisedModel(sayText('An answer to half a sentence.'), sayText('Happy to help with that.'));
  const { live, turn, say } = await call(model, { early: true });
  live.anticipate?.(turn('I would like'));
  await settle();
  expect(await say('I would like to book a time')).toBe('Happy to help with that.');
  expect(model.requests).toHaveLength(2);
  await live.finish({ by: 'caller_hung_up' });
});

it('an early answer neither acts nor speaks before the turn', async () => {
  const model = compromisedModel(
    sayText('Putting you through.', { type: 'forward', targetId: 'front-desk' } as never),
    sayText('Fine.'),
  );
  const { live, turn, outcomes } = await call(model, { early: true });
  live.anticipate?.(turn('Put me through to the front desk'));
  await settle(10);
  expect(model.requests).toHaveLength(1);
  expect(outcomes.entries).toEqual([]);
  expect(live.signal.aborted).toBe(false);
  await live.finish({ by: 'caller_hung_up' });
});

it('no part of the passphrase is sent to the model early', async () => {
  const model = compromisedModel(sayText('Fine.'));
  const { live, turn } = await call(model, { early: true, phrase: true });
  live.anticipate?.(turn('my code is cedar'));
  live.anticipate?.(turn('my code is cedar bridge'));
  live.anticipate?.(turn(`my code is ${PHRASE}`));
  await settle();
  expect(model.requests).toHaveLength(0);
  live.anticipate?.(turn('I would like to book a time'));
  await settle();
  expect(model.requests).toHaveLength(1);
  await live.finish({ by: 'caller_hung_up' });
});

it('off by default and when set off: nothing starts early', async () => {
  for (const early of [undefined, false]) {
    const model = compromisedModel(sayText('Fine.'));
    const { live } = await call(model, early === undefined ? {} : { early });
    expect(live.anticipate).toBeUndefined();
    await live.finish({ by: 'caller_hung_up' });
  }
});
