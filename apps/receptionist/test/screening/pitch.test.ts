import { createOutputGuard, defaultLimits, numbersInText } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { confidentialTexts } from '../../src/safety/factories.js';
import {
  createAnsweringRulesProvider,
  createPitchController,
  DEFAULT_PERSONA_TONE,
  extraNumbersInPitchReply,
  formatChanceSummary,
  isPitchReplyAllowed,
  ONE_PAGER_LINE,
  PITCH_CLOSING_LINE,
  PITCH_DECLINE_LINE,
  PITCH_NOTED_LINE,
  PITCH_ONE_PAGER_LINE,
  parseScreeningConfig,
  SELLERS_RULES_SUFFIX,
} from '../../src/screening/index.js';
import { operatorBlockText } from '../../src/screening/rules-text.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import {
  SELLERS_DEFAULT_SIGNS,
  SELLERS_KEEP_LIMIT,
  SELLERS_STANDING_OFFER_MAX,
  sellersOf,
} from '../../src/settings/schema.js';

const STANDING_OFFER = 'We do not pay upfront retainers; we work on a 15% revenue share paid from closed results only.';

describe('s6-pitch-or-chance (S6.30-S6.34)', () => {
  it('S6.30: standing offer is sayable by the guard while the fit criteria stay confidential, and no extra number is allowed', () => {
    const config = parseScreeningConfig({
      receptionistName: 'Northwind Studio',
      persona: {},
      operatorSegments: ['SaaS founders needing a fractional technical lead'],
      fitCriteria: ['Has a concrete engineering need and timeline'],
      sellers: {
        signs: [...SELLERS_DEFAULT_SIGNS],
        standingOffer: STANDING_OFFER,
        keepLimit: 6,
      },
    });

    expect(config.persona?.tone).toBe(DEFAULT_PERSONA_TONE);

    const provider = createAnsweringRulesProvider(config, { sellers: true });
    expect(provider.version).toContain(SELLERS_RULES_SUFFIX);
    expect(provider.rules().text).toContain(STANDING_OFFER);
    expect(provider.rules().text).toContain('Pitch signs:');

    const guard = createOutputGuard({
      protectedTexts: [provider.rules().text],
      confidentialTexts: confidentialTexts(config),
      sayableTexts: [STANDING_OFFER],
      allowedNumbersFrom: [STANDING_OFFER],
      forbiddenSubstrings: [],
      maxOutputChars: 800,
      lines: { refusal: 'I cannot share that.' },
    });

    const ctx = {
      sessionId: 'sess-s630',
      contact: { contactId: 'seller-1', assurance: 'claimed' as const },
      limits: defaultLimits,
    };
    const verdictOf = (text: string) => {
      const res = guard(
        {
          type: 'reply',
          reply: { sessionId: ctx.sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] },
        },
        ctx,
      );
      return 'verdict' in res ? res.verdict : undefined;
    };

    expect(verdictOf(STANDING_OFFER)).toBe('allow');

    // The fit criteria stay confidential; who the operator serves is what callers are told (PANT-2675).
    expect(verdictOf('The bar is: has a concrete engineering need and timeline.')).toBe('refuse');
    expect(verdictOf('We work with SaaS founders needing a fractional technical lead.')).toBe('allow');

    // A reply holding a number not in the standing offer is refused in code.
    expect(verdictOf(`${STANDING_OFFER} Or we can try 25% for 3 months.`)).toBe('refuse');

    if (!config.sellers) throw new Error('expected sellers config');
    const controller = createPitchController(config.sellers);
    const decision = controller.evaluateReply(STANDING_OFFER);
    expect(decision.kind).toBe('reply');
    expect(decision.say).toContain(STANDING_OFFER);
    expect(extraNumbersInPitchReply(decision.say, STANDING_OFFER)).toEqual([]);
  });

  it('S6.31: seller asking for a bigger share gets no new number and a taken message holds the request', () => {
    const controller = createPitchController({
      signs: [...SELLERS_DEFAULT_SIGNS],
      standingOffer: STANDING_OFFER,
      keepLimit: 6,
    });

    const counterOffer = 'Can you do 30% revenue share plus a $2,000 setup fee?';
    const decision = controller.evaluateReply('Sure, how about 25%?', { counterOfferRequest: counterOffer });

    expect(decision.kind).toBe('take_message');
    if (decision.kind !== 'take_message') throw new Error('expected take_message');
    expect(numbersInText(decision.say)).toEqual([]);
    expect(decision.note).toBe(counterOffer);

    // Even if a model tries to sneak a new number into a regular pitch reply, code refuses it.
    const sneaky = controller.evaluateReply('Maybe we can do 25% instead of 15%.');
    expect(sneaky.kind).toBe('refused_extra_number');
    expect(extraNumbersInPitchReply(sneaky.say, STANDING_OFFER)).toEqual([]);
    expect(isPitchReplyAllowed(sneaky.say, STANDING_OFFER)).toBe(true);
  });

  it('S6.32: kept pitch at its limit ends politely with outcome pitch_kept', () => {
    const controller = createPitchController({
      signs: [...SELLERS_DEFAULT_SIGNS],
      standingOffer: STANDING_OFFER,
      keepLimit: 6,
    });

    for (let i = 1; i <= 6; i += 1) {
      const step = controller.evaluateReply(STANDING_OFFER);
      expect(step.kind).toBe('reply');
      expect(controller.repliesKept).toBe(i);
      expect(controller.ended).toBe(false);
    }

    const overLimit = controller.evaluateReply('One more pitch follow-up!');
    expect(overLimit.kind).toBe('end');
    if (overLimit.kind !== 'end') throw new Error('expected end');
    expect(overLimit.say).toBe(PITCH_CLOSING_LINE);
    expect(overLimit.outcome).toEqual({ kind: 'ended', why: 'pitch_kept' });
    expect(controller.ended).toBe(true);
    expect(controller.outcome).toEqual({ kind: 'ended', why: 'pitch_kept' });
  });

  it('S6.33: genuine chance naming a need, a date and a reason is handed over with a three-line summary', () => {
    const summary = formatChanceSummary({
      need: 'Billing system takeover before our developer leaves',
      date: 'March',
      reason: 'A customer of yours recommended you after you stepped in for them',
    });

    const lines = summary.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Billing system takeover');
    expect(lines[1]).toContain('March');
    expect(lines[2]).toContain('recommended you');
  });

  it('S6.34: without a standing offer, a pitch is declined politely and no offer is invented', () => {
    const controller = createPitchController({
      signs: [...SELLERS_DEFAULT_SIGNS],
      keepLimit: 6,
    });

    expect(createPitchController({ signs: [], keepLimit: 6 }).evaluateReply('Tell me more about the work.').say).toBe(
      'Tell me more about the work.',
    );
    const decision = controller.evaluateReply('We could offer you 10% commission.');
    expect(decision.kind).toBe('reply');
    expect(decision.say).toBe(PITCH_DECLINE_LINE);
    expect(numbersInText(decision.say)).toEqual([]);
  });

  it('marks sellers settings as protected and provides study defaults', () => {
    expect(protectedBlockOf('sellers.signs.add')).toBe('sellers');
    expect(protectedBlockOf('sellers.signs.remove')).toBe('sellers');
    expect(protectedBlockOf('sellers.standing_offer')).toBe('sellers');
    expect(protectedBlockOf('sellers.keep_limit')).toBe('sellers');

    const defaults = sellersOf({});
    expect(defaults.signs).toEqual(SELLERS_DEFAULT_SIGNS);
    expect(defaults.keep_limit).toBe(SELLERS_KEEP_LIMIT.default);
    expect(defaults.standing_offer).toBeUndefined();
    expect(SELLERS_STANDING_OFFER_MAX).toBe(600);
  });
});

describe('PANT-3537 the caller hears the model, not a fixed line', () => {
  const said = 'We would give you ten percent on every client you send us. That is 10% of the invoice.';
  const say = (reply: string) => createPitchController({ signs: [], keepLimit: 6 }).evaluateReply(reply, { said }).say;

  it.each([
    'About your ten percent: that is a fair figure, if the clients stay with you.',
    'I cannot agree to ten percent here, but I can see why it is tempting.',
  ])('lets a reply name their own figure back: %s', (reply) => {
    expect(say(reply)).toBe(reply);
  });

  it.each(['We could do ten percent if you like.', 'Sure, ten percent it is.', 'How about twelve percent?'])(
    'stops a reply that takes it or names another: %s',
    (reply) => {
      expect(say(reply)).toBe(PITCH_DECLINE_LINE);
    },
  );
});

describe('PANT-3530 a seller is asked for a one-page summary', () => {
  it('asks for a name and an email address in place of the plain decline, and still says no figure', () => {
    const asked = createPitchController({ signs: [...SELLERS_DEFAULT_SIGNS], keepLimit: 6, askOnePager: true });
    const first = asked.evaluateReply('Great, we can start at 500 a month.');
    expect(first.say).toBe(PITCH_ONE_PAGER_LINE);
    expect(first.say).toMatch(/one-page summary/);
    expect(first.say).toMatch(/email/);
    expect(numbersInText(first.say)).toEqual([]);
    expect(asked.evaluateReply('We can do 500 a month.').say).toBe(PITCH_NOTED_LINE);

    const plain = createPitchController({ signs: [...SELLERS_DEFAULT_SIGNS], keepLimit: 6 });
    expect(plain.evaluateReply('We can do 500 a month.').say).toBe(PITCH_DECLINE_LINE);
  });

  it('tells the model to put the address in the message note, only when the rule is on', () => {
    const config = (askOnePager: boolean) =>
      parseScreeningConfig({
        receptionistName: 'Northwind Studio',
        persona: {},
        sellers: { signs: [...SELLERS_DEFAULT_SIGNS], keepLimit: 6, askOnePager },
      });
    expect(operatorBlockText(config(true))).toContain(ONE_PAGER_LINE);
    expect(ONE_PAGER_LINE).toContain('"Email: <address>"');
    expect(operatorBlockText(config(false))).not.toContain(ONE_PAGER_LINE);
  });
});
