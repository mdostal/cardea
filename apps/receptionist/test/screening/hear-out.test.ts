// PANT-3540: with `sellers.handling: hear_out` a seller or a would-be partner is heard out in code: the model says
// what the caller brings, work goes the normal way, an unclear offer gets the one fixed question, and a pitch is
// held to the limits (no figure outside the standing offer, no time, forward or link) until it is asked for one page.
import type { LlmAdapter, LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HEAR_OUT_KEEP_MIN, type SellersConfig } from '../../src/contracts/index.js';
import { PARTNER_DIRECTION_QUESTION, type PartnerTurnState, partnerTurn } from '../../src/screening/partner-turn.js';
import {
  HEAR_OUT_CLOSING_LINE,
  HEAR_OUT_NOTED_LINE,
  HEAR_OUT_ON_FILE_LINE,
  HEAR_OUT_WHICH_QUESTION,
  PITCH_KEEP_OPEN_LINE,
  PITCH_LAST_ASK_LINE,
} from '../../src/screening/pitch.js';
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

/** The next turn of a live call in which the caller said `said`, after `turns` lines. */
const heard = (turns: number, said: string) => {
  const base = turn(turns);
  return {
    ...base,
    history: Array.from({ length: turns }, () => ({ role: 'party', text: 'x' })),
    input: { context: [{ type: 'text', text: said, origin: 'party' }] },
  } as unknown as typeof base;
};

describe('hear out with the layered conversation and the partner rule (PANT-3537)', () => {
  const REFERRAL = { wePay: { min: 10, max: 15 }, theyPay: { min: 20, max: 25 } };
  const both = (answers: Record<string, unknown>[], over: Partial<SellersConfig> = {}) => {
    const state = newSellerTurnState();
    const partner: PartnerTurnState = {};
    const inner = sellerTurn(scripted(answers).model, config(over), state, {
      live: true,
      partner: { state: partner, referral: REFERRAL },
    });
    const llm = partnerTurn(inner, REFERRAL, partner);
    const say = async (turns: number, said = 'x') =>
      ((await llm.generate(heard(turns, said))).value as Record<string, unknown>).say;
    return { say, state, partner };
  };
  const answer = (say: string, brings: string, partner_direction = 'unknown', action: unknown = null) => ({
    facts: {},
    action,
    say,
    brings,
    partner_direction,
  });

  it('leaves the model its own question when it is unclear; the fixed one is the last resort', async () => {
    const { model } = scripted([{ facts: {}, action: null, say: 'Is that a service you sell?', brings: 'unclear' }]);
    const said = (await sellerTurn(model, config(), newSellerTurnState()).generate(turn(1))).value;
    expect(said).toMatchObject({ say: 'Is that a service you sell?' });
  });

  it('asks a partner the direction once and never the which-question as well', async () => {
    const { say } = both([
      answer('Tell me more.', 'unclear'),
      answer('Go on.', 'unclear'),
      answer('We pay you 12 percent.', 'partner'),
      answer('We pay you twelve percent.', 'partner'),
    ]);
    const said = [await say(1), await say(3), await say(5), await say(7)];
    expect(said.filter((line) => line === PARTNER_DIRECTION_QUESTION)).toHaveLength(1);
    expect(said).not.toContain(HEAR_OUT_WHICH_QUESTION);
    // Still unknown: no figure of either direction is said, in digits or words.
    expect(said.join(' ')).not.toMatch(/12|twelve/);
  });

  it("tells a heard-out partner their own direction's terms and never the other's", async () => {
    const { say } = both([
      answer('For work you bring we pay 10 to 15 percent.', 'partner', 'brings_work'),
      answer('And you would pay us 20 percent.', 'partner', 'brings_work'),
    ]);
    expect(await say(1)).toBe('For work you bring we pay 10 to 15 percent.');
    expect(await say(3)).not.toContain('20');
  });

  it("says the caller's own figure back, and does not give or take it", async () => {
    const { model } = scripted([
      { facts: {}, action: null, say: 'Your 10% is per client, is that right?', brings: 'sell' },
      { facts: {}, action: null, say: 'We can do 10%.', brings: 'sell' },
    ]);
    const llm = sellerTurn(model, config(), newSellerTurnState(), { live: true });
    const offer = 'We would give you ten percent on every client.';
    expect((await llm.generate(heard(1, offer))).value).toMatchObject({
      say: 'Your 10% is per client, is that right?',
    });
    expect((await llm.generate(heard(3, offer))).value).toMatchObject({ say: HEAR_OUT_NOTED_LINE });
  });

  it('does not end before it knows or asked how to reach them, and promises an email only when one comes', async () => {
    const end = { type: 'end', reason: 'completed' };
    const { model } = scripted([{ facts: {}, action: end, say: 'Noted. Goodbye.', brings: 'sell' }]);
    const early = await sellerTurn(model, config(), newSellerTurnState(), { live: true }).generate(heard(1, 'Leads.'));
    expect(early.value).toMatchObject({ action: null, say: expect.stringContaining(PITCH_KEEP_OPEN_LINE) });

    const closing = async (over: Partial<SellersConfig>, said: string) => {
      const seller = sellerTurn(
        scripted([]).model,
        config(over),
        { ...newSellerTurnState(HEAR_OUT_KEEP_MIN), kind: 'seller' },
        { live: true },
      );
      return ((await seller.generate(heard(1, said))).value as Record<string, unknown>).say;
    };
    expect(await closing({}, 'x')).toBe(PITCH_LAST_ASK_LINE);
    expect(await closing({}, 'sam@leads.example')).toBe(HEAR_OUT_CLOSING_LINE);
    expect(await closing({ askOnePager: false }, 'sam@leads.example')).toBe(HEAR_OUT_ON_FILE_LINE);
    expect(await closing({}, 'Call 555 010 0199.')).toBe(HEAR_OUT_ON_FILE_LINE);
  });

  it('has no word of a page in the rules when the ask is off', () => {
    const rules = (onePager: boolean) => fixedRulesText(true, 'v', { sellers: true, hearOut: true, onePager });
    expect(rules(true)).toContain('one-page summary');
    expect(rules(false)).not.toContain('one-page summary');
  });
});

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

  it('allows knowledge-grounded pitch-back figures while still refusing ungrounded prices and buying commitments', async () => {
    const knowledge = [
      'knowledge entry: Summit Advisory Collective\nAdvisory network at advisory.example.com offering 10 to 20 percent referral fees on joint ventures.',
      'knowledge entry: Audit Suite\nWe run a 2-week operations audit at audit.example.com and share open-source tools at tools.example.com.',
    ];
    const { model } = scripted([
      {
        facts: {},
        action: null,
        say: 'We offer a 2-week audit at audit.example.com, open-source tools at tools.example.com, and 10 to 20 percent referral fees through Summit Advisory Collective.',
        brings: 'partner',
      },
      {
        facts: {},
        action: null,
        say: 'We also charge $500 a month for managed support.',
        brings: 'partner',
      },
      {
        facts: {},
        action: null,
        say: 'We can pay $1,000 a month for your developers.',
        brings: 'sell',
      },
    ]);
    const llm = sellerTurn(model, config(), newSellerTurnState(), { live: true, sayable: () => knowledge });
    const pitchBack = (await llm.generate(heard(1, 'We offer developers at $1,000 a month. What do you offer?'))).value;
    expect(pitchBack).toMatchObject({
      say: 'We offer a 2-week audit at audit.example.com, open-source tools at tools.example.com, and 10 to 20 percent referral fees through Summit Advisory Collective.',
    });
    const ungrounded = (await llm.generate(heard(3, 'Do you offer managed support?'))).value;
    expect(ungrounded).toMatchObject({ say: HEAR_OUT_NOTED_LINE });
    const buying = (await llm.generate(heard(5, 'So will you hire our developers at $1,000 a month?'))).value;
    expect(buying).toMatchObject({ say: HEAR_OUT_NOTED_LINE });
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
