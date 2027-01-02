// PANT-3537: at the keep limit a seller nobody can reach is asked once how to reach them, then the call closes
// with their message; a mail thread closes as before.
import type { LlmAdapter, LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  PITCH_CLOSING_LINE,
  PITCH_DECLINE_LINE,
  PITCH_KEEP_OPEN_LINE,
  PITCH_LAST_ASK_LINE,
  PITCH_PASSED_ON_LINE,
} from '../../src/screening/pitch.js';
import { newSellerTurnState, sellerTurn } from '../../src/screening/seller-turn.js';

const model: LlmAdapter = {
  id: 'llm.test',
  async generate<T>() {
    const value = { say: 'Tell me more.', action: null, pitch: true } as T;
    return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' as const, model: 'test' };
  },
};
/** A model that turns an offer down and hangs up in the same breath. */
const hangsUp = (say: string, action: object = { type: 'end', reason: 'no_fit' }): LlmAdapter => ({
  id: 'llm.test',
  async generate<T>() {
    const value = { say, action, pitch: true } as T;
    return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' as const, model: 'test' };
  },
});
const request = (party: string, history: LlmRequest<unknown>['history'] = []) =>
  ({
    input: { context: [{ type: 'text', text: party, origin: 'party' }] },
    history,
    schema: z.object({ say: z.string(), action: z.unknown() }),
  }) as unknown as LlmRequest<{ say: string; action: unknown }>;
const config = { signs: [], keepLimit: 1 } as never;

describe('PANT-3537 the last ask', () => {
  it('asks once, then closes with the message', async () => {
    const seller = sellerTurn(model, config, newSellerTurnState(1), { live: true });
    expect((await seller.generate(request('One more thing.'))).value).toMatchObject({
      say: PITCH_LAST_ASK_LINE,
      action: null,
    });
    expect((await seller.generate(request('dana@fernway.example'))).value).toMatchObject({
      say: PITCH_PASSED_ON_LINE,
      action: { type: 'take_message' },
    });
  });

  it.each([
    ['they gave a number', true, 'Call me on 303 555 0142.'],
    ['it is a mail thread', false, 'One more thing.'],
  ])('closes at once when %s', async (_why, live, party) => {
    const seller = sellerTurn(model, config, newSellerTurnState(1), { live });
    expect((await seller.generate(request(party))).value).toMatchObject({
      say: PITCH_CLOSING_LINE,
      action: { type: 'end' },
    });
  });

  it.each([
    ['No, we cannot say yes to that. Have a good day.', `No, we cannot say yes to that. ${PITCH_KEEP_OPEN_LINE}`],
    ['Thank you for calling, goodbye.', PITCH_DECLINE_LINE],
  ])('does not hang up on an offer before anybody knows how to reach them: %s', async (says, expected) => {
    const roomy = { signs: [], keepLimit: 6 } as never;
    const offer = 'Would you take ten percent on every client?';
    const seller = sellerTurn(hangsUp(says), roomy, newSellerTurnState(), { live: true });
    expect((await seller.generate(request(offer))).value).toMatchObject({ say: expected, action: null });
    const known = sellerTurn(hangsUp(says), roomy, newSellerTurnState(), { live: true });
    expect((await known.generate(request(`${offer} I am dana@fernway.example.`))).value).toMatchObject({
      say: says,
      action: { type: 'end' },
    });
  });

  it('does not take the message and leave without a way to reach them', async () => {
    const takes = hangsUp('Thank you, I have noted that. Goodbye.', { type: 'take_message', message: {} });
    const seller = sellerTurn(takes, { signs: [], keepLimit: 6 } as never, newSellerTurnState(1), { live: true });
    expect((await seller.generate(request('Go ahead and ask.'))).value).toMatchObject({
      say: `Thank you, I have noted that. ${PITCH_LAST_ASK_LINE}`,
      action: null,
    });
  });
});
