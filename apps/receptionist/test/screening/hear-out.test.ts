// PANT-3540: with `sellers.handling: hear_out` a seller or a would-be partner is heard out in code: the model says
// what the caller brings, work goes the normal way, an unclear offer gets the one fixed question, and a pitch is
// held to the limits (no figure outside the standing offer, no time, forward or link) until it is asked for one page.
import type { LlmAdapter, LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HEAR_OUT_KEEP_MIN, type SellersConfig } from '../../src/contracts/index.js';
import { HEAR_OUT_CLOSING_LINE, HEAR_OUT_NOTED_LINE, HEAR_OUT_WHICH_QUESTION } from '../../src/screening/pitch.js';
import { fixedRulesText, HEAR_OUT_RULES_SUFFIX } from '../../src/screening/rules-text.js';
import { newSellerTurnState, sellerTurn } from '../../src/screening/seller-turn.js';

const TURN = z.object({ facts: z.record(z.string(), z.string()), action: z.unknown(), say: z.string() });

const config = (over: Partial<SellersConfig> = {}): SellersConfig => ({
  signs: ['Asks for money'],
  keepLimit: 6,
  handling: 'hear_out',
  ...over,
});

/** A turn model that answers each call with the next of `answers`, and keeps the requests. */
function scripted(answers: Record<string, unknown>[]) {
  const requests: LlmRequest<unknown>[] = [];
  const model: LlmAdapter = {
    id: 'scripted',
    async generate<T>(request: LlmRequest<T>) {
      requests.push(request as LlmRequest<unknown>);
      const value = answers.shift() ?? { facts: {}, action: null, say: 'Go on.', brings: 'work' };
      return {
        value: value as T,
        usage: { inputTokens: 0, outputTokens: 0 },
        finishReason: 'stop' as const,
        model: 'x',
      };
    },
  };
  return { model, requests };
}

const turn = (turns: number) =>
  ({
    input: { parts: [] },
    history: Array.from({ length: turns }, () => ({ role: 'user', content: 'x' })),
    schema: TURN,
    maxOutputTokens: 100,
    timeoutMs: 1000,
    signal: new AbortController().signal,
    noTools: { __noTools: true },
  }) as unknown as LlmRequest<z.infer<typeof TURN>>;

describe('hear out (PANT-3540)', () => {
  it('asks the model what the caller brings, and lets work go the normal way', async () => {
    const { model, requests } = scripted([
      { facts: {}, action: { type: 'forward', targetId: 'ops' }, say: 'Putting you through.', brings: 'work' },
    ]);
    const state = newSellerTurnState();
    const answer = (await sellerTurn(model, config(), state).generate(turn(1))).value as Record<string, unknown>;
    expect(Object.keys((requests[0]?.schema as z.ZodObject | undefined)?.shape ?? {})).toContain('brings');
    expect(answer).toEqual({ facts: {}, action: { type: 'forward', targetId: 'ops' }, say: 'Putting you through.' });
    expect(state).toMatchObject({ pitch: false, kept: 0 });
    expect(state.kind).toBeUndefined();
  });

  it('asks the one fixed question once when it is unclear', async () => {
    const { model } = scripted([
      { facts: {}, action: { type: 'take_message', message: {} }, say: 'Tell me more.', brings: 'unclear' },
      { facts: {}, action: null, say: 'Again?', brings: 'unclear' },
    ]);
    const state = newSellerTurnState();
    const llm = sellerTurn(model, config(), state);
    const first = (await llm.generate(turn(1))).value as Record<string, unknown>;
    expect(first.say).toBe(HEAR_OUT_WHICH_QUESTION);
    expect(first.action).toBeNull();
    // Asked once: the next unclear turn is the model's own.
    expect(((await llm.generate(turn(3))).value as Record<string, unknown>).say).toBe('Again?');
  });

  it('hears a seller out: no figure, no time, no forward, and the kind sticks', async () => {
    const { model } = scripted([
      {
        facts: {},
        action: { type: 'select', optionId: 'slot-1' },
        say: 'So you sell bookkeeping. What does it cost?',
        brings: 'sell',
      },
      { facts: {}, action: { type: 'forward', targetId: 'ops' }, say: 'So that is 300 a month.', brings: 'work' },
    ]);
    const state = newSellerTurnState();
    const llm = sellerTurn(model, config(), state);
    const first = (await llm.generate(turn(1))).value as Record<string, unknown>;
    expect(first).toMatchObject({ action: null, say: 'So you sell bookkeeping. What does it cost?' });
    const second = (await llm.generate(turn(3))).value as Record<string, unknown>;
    expect(second).toMatchObject({ action: null, say: HEAR_OUT_NOTED_LINE });
    expect(state).toMatchObject({ kind: 'seller', pitch: true, kept: 2, closed: false });
  });

  it('keeps at least HEAR_OUT_KEEP_MIN replies, then asks for one page and ends', async () => {
    const { model } = scripted(
      Array.from({ length: HEAR_OUT_KEEP_MIN + 1 }, () => ({
        facts: {},
        action: null,
        say: 'And how would referrals work?',
        brings: 'partner',
      })),
    );
    const state = newSellerTurnState();
    const llm = sellerTurn(model, config({ keepLimit: 2 }), state);
    for (let i = 0; i < HEAR_OUT_KEEP_MIN; i++) {
      expect(((await llm.generate(turn(i * 2 + 1))).value as Record<string, unknown>).say).not.toBe(
        HEAR_OUT_CLOSING_LINE,
      );
    }
    const last = (await llm.generate(turn(HEAR_OUT_KEEP_MIN * 2 + 1))).value as Record<string, unknown>;
    expect(last).toMatchObject({ say: HEAR_OUT_CLOSING_LINE, action: { type: 'end', reason: 'completed' } });
    expect(state).toMatchObject({ kind: 'partner', closed: true });
  });

  it('a guard rephrase in the same turn is counted once', async () => {
    const { model } = scripted([
      { facts: {}, action: null, say: 'Who are you with?', brings: 'sell' },
      { facts: {}, action: null, say: 'Which company?', brings: 'sell' },
    ]);
    const state = newSellerTurnState();
    const llm = sellerTurn(model, config(), state);
    await llm.generate(turn(1));
    await llm.generate(turn(1));
    expect(state.kept).toBe(1);
  });

  it('the decline handling keeps asking whether it is a pitch', async () => {
    const { model, requests } = scripted([{ facts: {}, action: null, say: 'Hello.', pitch: false }]);
    await sellerTurn(model, config({ handling: 'decline' }), newSellerTurnState()).generate(turn(1));
    const keys = Object.keys((requests[0]?.schema as z.ZodObject | undefined)?.shape ?? {});
    expect(keys).toContain('pitch');
    expect(keys).not.toContain('brings');
  });

  it('the rules sort callers by what they bring only when hearing out', () => {
    const heard = fixedRulesText(true, `v${HEAR_OUT_RULES_SUFFIX}`, { sellers: true, hearOut: true });
    expect(heard).toContain('Hear a seller or a would-be partner out once.');
    expect(heard).toContain('one-page summary');
    expect(heard).not.toContain('decline politely and invent no offer');
    const declined = fixedRulesText(true, 'v', { sellers: true });
    expect(declined).toContain('decline politely and invent no offer');
    expect(declined).not.toContain('would-be partner');
  });

  it('hears out in a meeting it screens or hosts, never as a guest, and never declines there', () => {
    const answering = { sellers: true, hearOut: true };
    for (const place of ['meeting', 'meeting_host'] as const) {
      expect(fixedRulesText(true, 'v', answering, place)).toContain('Hear a seller or a would-be partner out once.');
    }
    expect(fixedRulesText(true, 'v', answering, 'meeting_stance')).not.toContain('would-be partner');
    const declining = fixedRulesText(true, 'v', { sellers: true }, 'meeting');
    expect(declining).not.toContain('decline politely and invent no offer');
    expect(declining).not.toContain('would-be partner');
  });

  it('passes turns through untouched while the limits are not active', async () => {
    const { model, requests } = scripted([{ facts: {}, action: { type: 'forward', targetId: 'ops' }, say: 'Sure.' }]);
    const state = newSellerTurnState();
    const answer = (await sellerTurn(model, config(), state, { active: () => false }).generate(turn(1))).value;
    expect(Object.keys((requests[0]?.schema as z.ZodObject | undefined)?.shape ?? {})).not.toContain('brings');
    expect(answer).toEqual({ facts: {}, action: { type: 'forward', targetId: 'ops' }, say: 'Sure.' });
    expect(state).toMatchObject({ pitch: false, kept: 0 });
  });
});
