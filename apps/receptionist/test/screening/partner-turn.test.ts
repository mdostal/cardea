// PANT-3530: a partner is asked which way the work goes, and the two directions' referral terms are never mixed.
// Held in code around the turn model: while the direction is unknown a referral figure is replaced with the
// question, and once it is known a figure of the other direction is replaced with this direction's terms.
// Invented figures only.
import type { LlmAdapter, LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  PARTNER_DIRECTION_LINE,
  PARTNER_DIRECTION_QUESTION,
  type PartnerTurnState,
  parseScreeningConfig,
  partnerReply,
  partnerTurn,
} from '../../src/screening/index.js';
import { operatorBlockText } from '../../src/screening/rules-text.js';

const REFERRAL = { wePay: { min: 10, max: 15 }, theyPay: { min: 20, max: 25 } };

describe('PANT-3530 partner direction', () => {
  it('asks which way the work goes before any referral figure is said', () => {
    expect(partnerReply('We pay 10 to 15 percent for work you bring.', REFERRAL, undefined)).toBe(
      PARTNER_DIRECTION_QUESTION,
    );
    expect(partnerReply('They can call back at 10 tomorrow.', REFERRAL, undefined)).toBeUndefined();
    expect(partnerReply('Happy to hear more about your agency.', REFERRAL, undefined)).toBeUndefined();
  });

  it('says only the terms of the direction the party named, never both', () => {
    expect(partnerReply('We pay a 12% referral fee.', REFERRAL, 'brings_work')).toBeUndefined();
    const mixed = partnerReply('You would pay us 20 percent.', REFERRAL, 'brings_work');
    expect(mixed).toBe(
      'When the other party brings work to us, we pay the other party a referral fee of 10 to 15 percent of that work.',
    );
    expect(partnerReply('You pay us 22%.', REFERRAL, 'wants_work')).toBeUndefined();
    expect(partnerReply('We pay you 10 to 15 percent.', REFERRAL, 'wants_work')).toMatch(
      /^When we send work to the other party, the other party pays us a referral fee of 20 to 25 percent/,
    );
    expect(partnerReply('We pay you 15 percent.', { theyPay: REFERRAL.theyPay }, 'brings_work')).toBeUndefined();
  });

  it('holds the first direction the model names for the rest of the conversation, and strips the field', async () => {
    const answers = [
      { say: 'We pay 10 to 15 percent, or you pay 20 to 25 percent.', action: null, partner_direction: 'unknown' },
      { say: 'Great, we pay 12 percent on work you bring.', action: null, partner_direction: 'brings_work' },
      { say: 'Then you pay us 20 percent.', action: null, partner_direction: 'wants_work' },
    ];
    const seen: string[][] = [];
    const model: LlmAdapter = {
      id: 'scripted',
      async generate<T>(request: LlmRequest<T>) {
        seen.push(Object.keys((request.schema as unknown as z.ZodObject).shape));
        return {
          value: answers.shift() as T,
          usage: { inputTokens: 0, outputTokens: 0 },
          finishReason: 'stop' as const,
          model: 'scripted',
        };
      },
    };
    const state: PartnerTurnState = {};
    const wrapped = partnerTurn(model, REFERRAL, state);
    const schema = z.object({ say: z.string(), action: z.null() });
    const ask = async () =>
      (
        await wrapped.generate({
          input: [] as never,
          history: [],
          schema,
          maxOutputTokens: 100,
          timeoutMs: 1000,
          signal: new AbortController().signal,
          noTools: undefined as never,
        })
      ).value as Record<string, unknown>;
    const first = await ask();
    expect(first.say).toBe(PARTNER_DIRECTION_QUESTION);
    expect(first).not.toHaveProperty('partner_direction');
    expect(seen[0]).toContain('partner_direction');
    expect((await ask()).say).toBe('Great, we pay 12 percent on work you bring.');
    expect(state.direction).toBe('brings_work');
    expect((await ask()).say).toMatch(/^When the other party brings work to us, we pay/);
    expect(state.direction).toBe('brings_work');
  });

  it('tells the model to ask first, only when the rule is on and terms are set', () => {
    const config = (partnerDirection: boolean) => ({
      ...parseScreeningConfig({ receptionistName: 'Northwind Studio', persona: {} }),
      desk: { offers: [], examples: [], fillers: false, referral: REFERRAL },
      houseRules: { pricesFromKnowledge: true, askOnePager: true, partnerDirection },
    });
    expect(operatorBlockText(config(true))).toContain(PARTNER_DIRECTION_LINE);
    expect(operatorBlockText(config(false))).not.toContain(PARTNER_DIRECTION_LINE);
  });
});
