// The context-first ask and the pre-call cheatsheet (PANT-2946, S13.8). Every firm, person and address is invented.
import { describe, expect, it } from 'vitest';
import { policyFallbacks } from '../../src/policy/slots.js';
import type { ContextAsks } from '../../src/settings/context-asks.js';
import { buildContextAsk, extraNumbersInAsk } from '../../src/triage/context-ask.js';
import type { FoundSignal, TriageDecision } from '../../src/triage/types.js';
import { examplePolicy } from '../policy/support.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');

const ASKS: ContextAsks = {
  opening: 'Thanks for reaching out.',
  scope: 'Could you share what the engagement covers and how long it runs?',
  compensation: 'What range is budgeted for it?',
  role: 'Which role do you have in mind?',
  general: 'Could you tell me a little more about what you have in mind?',
  async_video: 'If it is easier, a short recorded video works too.',
  screener_call: 'A short call with my screener is also possible',
  closing: 'Best regards',
};

const signal = (s: FoundSignal['signal'], note: string): FoundSignal => ({ signal: s, by: 'rules', note });

const decision = (
  signals: FoundSignal[],
  over: Partial<Pick<TriageDecision, 'route' | 'mayDraft'>> = {},
): Pick<TriageDecision, 'route' | 'signals' | 'mayDraft'> => ({
  route: 'request_context_first',
  signals,
  mayDraft: true,
  ...over,
});

const NOTES = [
  signal('missing_scope', 'INTERNAL-NOTE scope never stated'),
  signal('missing_compensation', 'INTERNAL-NOTE 42 percent below the floor'),
  signal('young_domain', 'INTERNAL-NOTE domain registered 9 days ago'),
];

describe('S13.8 the context-first ask', () => {
  it('is made only of the lines the operator wrote, picked by the reasons, and offers the policy fallbacks', () => {
    const fallbacks = policyFallbacks(examplePolicy(), NOW);
    const ask = buildContextAsk({ decision: decision(NOTES), asks: ASKS, fallbacks });
    if (!ask) throw new Error('no ask');
    expect(ask.lines).toEqual(['opening', 'scope', 'compensation', 'async_video', 'screener_call', 'closing']);
    expect(ask.fallbacks).toEqual(['async_video', 'screener_call']);
    // Every paragraph is an operator line; the screener call carries the date label code made from the policy.
    const paragraphs = ask.text.split('\n\n');
    expect(paragraphs).toEqual([
      ASKS.opening,
      ASKS.scope,
      ASKS.compensation,
      ASKS.async_video,
      `${ASKS.screener_call} (from Mon, Dec 21)`,
      ASKS.closing,
    ]);
    // Nothing about why it asked goes out.
    expect(ask.text).not.toMatch(/INTERNAL-NOTE|missing_|young_domain|role_mismatch|registered|floor/);
    // The only figures not in an operator line are those of the date label code made from the policy.
    expect(extraNumbersInAsk(ask.text, Object.values(ASKS) as string[])).toEqual(['21']);
    expect(extraNumbersInAsk(ask.text, [...(Object.values(ASKS) as string[]), 'from Mon, Dec 21'])).toEqual([]);
  });

  it('falls back to the general line when no reason line fits, and leaves out lines the operator did not write', () => {
    const asks: ContextAsks = { general: ASKS.general };
    const ask = buildContextAsk({
      decision: decision([signal('time_zone_conflict', 'INTERNAL-NOTE Dubai')]),
      asks,
      fallbacks: policyFallbacks(examplePolicy(), NOW),
    });
    expect(ask).toEqual({ text: ASKS.general, lines: ['general'], fallbacks: [] });
  });

  it('drafts nothing on another route, when drafting is off, or when no reason line is written', () => {
    expect(buildContextAsk({ decision: decision(NOTES, { route: 'escalate_or_book' }), asks: ASKS })).toBeUndefined();
    expect(buildContextAsk({ decision: decision(NOTES, { mayDraft: false }), asks: ASKS })).toBeUndefined();
    expect(buildContextAsk({ decision: decision(NOTES), asks: { opening: ASKS.opening } })).toBeUndefined();
    expect(buildContextAsk({ decision: decision(NOTES), asks: {} })).toBeUndefined();
  });

  it('finds a figure the operator did not write (D62)', () => {
    expect(extraNumbersInAsk('Our rate is 250 an hour.', ['What range is budgeted?'])).toEqual(['250']);
    expect(extraNumbersInAsk('A call from Mon, Dec 21.', ['from Mon, Dec 21'])).toEqual([]);
  });

  it('policyFallbacks gives the async video and the screener call in policy order, never the evening window', () => {
    const fallbacks = policyFallbacks(examplePolicy(), NOW);
    expect(fallbacks).toEqual([
      { kind: 'async_video' },
      { kind: 'screener_call', earliest: '2026-12-21T15:00:00.000Z', label: 'from Mon, Dec 21' },
    ]);
    expect(policyFallbacks({ ...examplePolicy(), fallbacks: [] }, NOW)).toEqual([]);
  });
});
