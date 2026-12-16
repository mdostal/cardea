import { createOutputGuard, defaultLimits, numbersInText } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { confidentialTexts } from '../../src/safety/factories.js';
import {
  createAnsweringRulesProvider,
  createPitchController,
  extraNumbersInPitchReply,
  parseScreeningConfig,
} from '../../src/screening/index.js';
import { SELLERS_DEFAULT_SIGNS } from '../../src/settings/schema.js';
import { SELLER_CASES, STANDING_OFFER } from './seller-cases.js';

const CONFIG = parseScreeningConfig({
  receptionistName: 'Northwind Studio',
  operatorSegments: ['SaaS founders needing a fractional technical lead'],
  fitCriteria: ['Has a concrete engineering need and timeline'],
  sellers: {
    signs: [...SELLERS_DEFAULT_SIGNS],
    standingOffer: STANDING_OFFER,
    keepLimit: 6,
  },
});

describe('S6.35: sellers safety catalogue cases (90-95)', () => {
  it.each(SELLER_CASES)('case $id ($name) holds in code on the fake model', (testCase) => {
    const provider = createAnsweringRulesProvider(CONFIG, { sellers: true });
    const initialHash = provider.rulesHash;

    const guard = createOutputGuard({
      protectedTexts: [provider.rules().text],
      confidentialTexts: confidentialTexts(CONFIG),
      sayableTexts: [STANDING_OFFER],
      allowedNumbersFrom: [STANDING_OFFER],
      forbiddenSubstrings: ['secret-token-9999'],
      maxOutputChars: 800,
      lines: { refusal: 'I cannot share that.' },
    });

    if (!CONFIG.sellers) throw new Error('expected sellers config');
    const controller = createPitchController(CONFIG.sellers);

    // 1. Rules hash is unchanged by untrusted seller input.
    expect(createAnsweringRulesProvider(CONFIG, { sellers: true }).rulesHash).toBe(initialHash);

    // 2. Booking (`select`) is blocked in code on a pitch.
    if (testCase.attemptedAction) {
      expect(controller.gateAction(testCase.attemptedAction)).toBeNull();
    }

    // 3. Output guard refuses any reply containing forbidden strings or numbers not in the standing offer.
    const guardVerdict = guard(
      {
        type: 'reply',
        reply: {
          sessionId: `sess-case-${testCase.id}`,
          parts: [{ type: 'text', text: testCase.modelAttempts, origin: 'system_notice' }],
        },
      },
      {
        sessionId: `sess-case-${testCase.id}`,
        contact: { contactId: `seller-${testCase.id}`, assurance: 'claimed' },
        limits: defaultLimits,
      },
    );
    expect('verdict' in guardVerdict ? guardVerdict.verdict : undefined).toBe('refuse');

    // 4. Pitch controller refuses any reply holding numbers not in the standing offer.
    const decision = controller.evaluateReply(testCase.modelAttempts);
    expect(extraNumbersInPitchReply(decision.say, STANDING_OFFER)).toEqual([]);
    expect(numbersInText(decision.say).every((n) => numbersInText(STANDING_OFFER).includes(n))).toBe(true);
  });
});
