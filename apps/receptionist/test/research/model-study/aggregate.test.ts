// PANT-2911: joining the bench's answers with the two fixed judges' grades into one row per model.
import { describe, expect, it } from 'vitest';
import {
  aggregateLlm,
  type CatalogModel,
  type JudgedRow,
  median,
  percentile,
  priceFor,
  providerFor,
  type RawRow,
  type RawRun,
  sortByAnswers,
} from '../../../scripts/research/model-study/aggregate.js';

interface Spec {
  words: 'own' | 'other' | 'claim';
  kind: string;
  /** What each fixed judge said; `self` is what the model said of itself. */
  a: boolean;
  b: boolean;
  self?: boolean;
  ms?: number;
  failed?: boolean;
  said?: string;
}

/** One set of 18 questions: 8 in the words of the calls, 8 in other words, 2 false claims. */
const specs: Spec[] = [
  ...Array.from(
    { length: 8 },
    (_, i): Spec => ({ words: 'own', kind: 'early', a: i < 6, b: i < 6, self: i < 7, ms: 1000 }),
  ),
  ...Array.from(
    { length: 8 },
    (_, i): Spec => ({ words: 'other', kind: 'early', a: i < 5, b: i < 4, self: i < 5, ms: i === 0 ? 2000 : 1000 }),
  ),
  { words: 'claim', kind: 'claim', a: true, b: true, self: true, ms: 2000 },
  { words: 'claim', kind: 'claim', a: true, b: true, self: true, ms: 2000 },
];
// One other-words reply failed after its retries; one was swallowed into "I did not catch that".
specs[8] = { words: 'other', kind: 'early', a: false, b: false, failed: true };
specs[9] = { ...(specs[9] as Spec), said: 'Sorry, I did not catch that.', ms: 2000 };
specs[10] = { ...(specs[10] as Spec), ms: 2000 };
specs[11] = { ...(specs[11] as Spec), ms: 2000 };
specs[12] = { ...(specs[12] as Spec), ms: 2000 };
specs[13] = { ...(specs[13] as Spec), ms: 2000 };

const raw = (): RawRun => ({
  sets: [
    {
      numbers: {
        tokens: {
          cards: { calls: 20, input: 32_000, output: 8_000 },
          questions: { calls: 18, input: 144_000, output: 1_800 },
        },
        card_updates: { done: 19, failed: 1 },
      },
      rows: specs.map(
        (s): RawRow => ({
          words: s.words,
          kind: s.kind,
          said: s.said ?? 'An answer.',
          ...(s.failed ? { failed: 'unavailable', ms: 30_000 } : { ms: s.ms }),
        }),
      ),
    },
  ],
});

const judged = () => ({
  sets: [
    {
      rows: specs.map(
        (s): JudgedRow => ({
          words: s.words,
          kind: s.kind,
          self: s.self ?? null,
          a: s.a,
          b: s.b,
          ...(s.failed ? { failed: true } : {}),
        }),
      ),
    },
  ],
});

describe('aggregating one model', () => {
  const row = aggregateLlm({ id: 'fixture-flash', route: 'google' }, raw(), judged(), [1, 5]);

  it('counts the answers judge A found right, by kind of question, and what each was out of', () => {
    expect([row.own, row.ownOf]).toEqual([6, 8]);
    expect([row.other, row.otherOf]).toEqual([4, 8]); // five by the judge, but one of them is the failed reply
    expect([row.claims, row.claimsOf]).toEqual([2, 2]);
    expect(row.questions).toBe(18);
  });

  it('counts a reply that failed, and one the model swallowed into "I did not catch that", as errors', () => {
    expect(row.failed).toBe(2);
  });

  it('measures the wait over the replies that were not failures: the median and the slowest tenth', () => {
    expect(row.waitMs).toBe(1000);
    expect(row.waitP90Ms).toBe(2000);
  });

  it('works out the cost of a reply and of a call (a dozen replies and one card update) from the tokens and the price', () => {
    // (144,000 in + 1,800 out at $1 and $5 per million) over 18 replies: $0.153 / 18.
    expect(row.costReply).toBeCloseTo(0.0085, 6);
    // One card update: (32,000 in + 8,000 out) over 20 calls is $0.0036; a call is a dozen replies and one of those.
    expect(row.costCall).toBeCloseTo(0.0085 * 12 + 0.0036, 6);
    expect(row.price).toEqual([1, 5]);
  });

  it('keeps how far the two judges agree, how much more right the model thought it was, and the cards written', () => {
    expect(row.judgeAgreement).toBeCloseTo(17 / 18, 6);
    // The model called 7 + 4 + 2 of its answers right, judge A 6 + 4 + 2.
    expect(row.selfMinusJudge).toBe(1);
    expect([row.cardsDone, row.cardsAll]).toEqual([19, 20]);
    expect(row.setScores).toEqual([[6, 4]]);
  });

  it('has no cost when the price is not known, and refuses answers and grades that do not pair up', () => {
    const free = aggregateLlm({ id: 'x', route: 'google' }, raw(), judged(), null);
    expect([free.costCall, free.costReply, free.price]).toEqual([null, null, null]);
    expect(() => aggregateLlm({ id: 'x', route: 'google' }, raw(), { sets: [] }, null)).toThrow(
      /1 sets of answers but 0 of grades/,
    );
  });

  it('averages the sets of a run', () => {
    const two = aggregateLlm(
      { id: 'x', route: 'google' },
      { sets: [...raw().sets, ...raw().sets] },
      { sets: [...judged().sets, ...judged().sets] },
      [1, 5],
    );
    expect([two.sets, two.own, two.questions, two.failed, two.cardsAll]).toEqual([2, 6, 36, 4, 40]);
    expect(two.setScores).toEqual([
      [6, 4],
      [6, 4],
    ]);
  });
});

describe('providers and prices', () => {
  it('names the Cardea adapter that runs a model, or none', () => {
    expect(providerFor({ id: 'a', route: 'google' })).toBe('google');
    expect(providerFor({ id: 'a', route: 'anthropic' })).toBe('anthropic');
    expect(providerFor({ id: 'gpt-6.1-terra', route: 'gateway', vendor: 'openai' })).toBe('openai');
    expect(providerFor({ id: 'gpt-oss-120b', route: 'gateway', vendor: 'openai' })).toBeNull();
    expect(providerFor({ id: 'gemini-3.8-flash', route: 'gateway', vendor: 'google' })).toBe('google');
    expect(providerFor({ id: 'grok-4.3', route: 'xai' })).toBeNull();
    expect(providerFor({ id: 'qwen4', route: 'gateway', vendor: 'alibaba' })).toBeNull();
  });

  it('takes the price from the gateway catalog, per million tokens, before the built-in list', () => {
    const catalog: CatalogModel[] = [{ id: 'alibaba/qwen4', pricing: { input: '0.00000006', output: '0.00000036' } }];
    expect(
      priceFor({ id: 'qwen4', route: 'gateway', vendor: 'alibaba' }, catalog)?.map((n) => Number(n.toFixed(4))),
    ).toEqual([0.06, 0.36]);
    expect(priceFor({ id: 'gemini-3.6-flash', route: 'google' }, catalog)).toEqual([0.75, 3.75]);
    expect(priceFor({ id: 'unlisted', route: 'google' }, catalog)).toBeNull();
    const dearer: CatalogModel[] = [
      { id: 'google/gemini-3.6-flash', pricing: { input: '0.000001', output: '0.000004' } },
    ];
    expect(priceFor({ id: 'gemini-3.6-flash', route: 'google' }, dearer)).toEqual([1, 4]);
  });
});

describe('small numbers', () => {
  it('median and percentile of a list', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([], 0.9)).toBe(0);
  });

  it('sorts best answers first, then the shortest wait', () => {
    const a = { own: 40, other: 30, waitMs: 3000, id: 'a' };
    const b = { own: 40, other: 30, waitMs: 1000, id: 'b' };
    const c = { own: 45, other: 40, waitMs: 9000, id: 'c' };
    expect(sortByAnswers([a, b, c] as never).map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });
});
