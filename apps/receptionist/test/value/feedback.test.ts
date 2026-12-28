// s21-value-feedback (PANT-3407, D106, D117): the operator's worth-it marks propose value policy changes that a
// person accepts. Invented slugs, threads and numbers only.
import { describe, expect, it } from 'vitest';
import { AUTO_KINDS } from '../../src/core/improve.js';
import { valueFeedbackMarkOperation } from '../../src/operations/ops/value.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { HomePath, Slug } from '../../src/store/slug.js';
import { type FeedbackMark, proposeFromMarks } from '../../src/value/feedback.js';
import { DEFAULT_VALUE_POLICY } from '../../src/value/policy.js';
import { decideValueOutcome, readValueOutcome, readValuePolicy } from '../../src/value/policy-store.js';
import { saveRating } from '../../src/value/store.js';
import type { RequestKind } from '../../src/value/types.js';
import { policyHome } from './policy-support.js';

type Home = Awaited<ReturnType<typeof policyHome>>;

let n = 0;
/** Rates a mail thread of `slug` and decides it under the active policy, as the sweep does. */
async function decidedThread(p: Home, slug: string, score: number, kind: RequestKind = 'buy') {
  n += 1;
  const item = { kind: 'thread' as const, channel: 'channel.gmail', id: `th-${n}` };
  const file = await openReceptionistFile(p.h.home as HomePath, slug as Slug);
  try {
    const { rating } = await saveRating(
      file.store,
      {
        item,
        score,
        band: score >= 70 ? 'operator' : 'assistant',
        thin: false,
        hold: null,
        kind,
        reasons: [],
        claims: [],
        redFlags: [],
        sources: ['request'],
        ratedAt: new Date().toISOString(),
      },
      `fp-${n}`,
      `rq-${n}`,
    );
    const { outcome } = await decideValueOutcome(p.h.home, slug, rating, { source: 'mail', eventType: '', at: null });
    return { item, outcome };
  } finally {
    await file.close();
  }
}

async function mark(p: Home, slug: string, id: string, answer: 'yes' | 'no') {
  const res = await p.h.run(['value', 'mark', slug, 'thread', id, '--worth-it', answer, '--json']);
  expect(res.err, `mark ${id}`).toBe('');
  return JSON.parse(res.out);
}

async function policyShow(p: Home) {
  return JSON.parse(await p.ok(['value', 'policy', 'show', '--json']));
}

describe('S21.20 three assistant calls marked worth it propose one lower threshold, applied only once a person accepts', () => {
  it('proposes one per-kind rule with its replay count and leaves the policy unchanged until approved', async () => {
    const p = await policyHome();
    const a = await decidedThread(p, 'studio', 55);
    const b = await decidedThread(p, 'front', 60);
    const c = await decidedThread(p, 'studio', 65);
    // Not marked: one buy item in the moved range, one under it, and another kind in the range.
    await decidedThread(p, 'front', 62);
    await decidedThread(p, 'studio', 50);
    await decidedThread(p, 'studio', 58, 'advice');
    for (const t of [a, b, c]) expect(t.outcome.outcome).toBe('assistant');

    const first = await mark(p, 'studio', a.item.id, 'yes');
    expect(first).toMatchObject({ worth_it: true, outcome: 'assistant', score: 55, kind: 'buy', proposal: null });
    expect((await mark(p, 'front', b.item.id, 'yes')).proposal).toBeNull();
    expect((await policyShow(p)).pending).toEqual([]);

    const third = await mark(p, 'studio', c.item.id, 'yes');
    expect(third.proposal.changes).toEqual([
      { kind: 'buy', direction: 'lower', operator_from: 55, marks: 3, rule: 'feedback_buy' },
    ]);
    // The three marked items and the unmarked buy item at 62 would move; 50 and the advice item would not.
    expect(third.proposal.replay_moved).toBe(4);
    expect(third.proposal.pending_approval.summary).toMatch(
      /^From your worth-it marks: 3 assistant calls of kind buy marked worth it: buy items go to you from 55 \(rule feedback_buy\)\. Replayed on a copy: 4 past items would move\. Change who takes which request: you from 70 points,/,
    );

    // Still the shipped policy, one proposal waiting, and the items keep their outcome.
    const shown = await policyShow(p);
    expect(shown.revision).toBe(0);
    expect(shown.policy.rules).toEqual([]);
    expect(shown.pending).toHaveLength(1);
    expect(shown.pending[0].id).toBe(third.proposal.pending_approval.id);
    expect((await readValueOutcome(p.h.home, 'studio', c.item))?.outcome).toBe('assistant');

    // Marking again does not ask twice.
    const again = await mark(p, 'studio', c.item.id, 'yes');
    expect(again.proposal.pending_approval.id).toBe(third.proposal.pending_approval.id);
    expect((await policyShow(p)).pending).toHaveLength(1);

    const shown2 = JSON.parse(await p.ok(['value', 'show', 'studio', 'thread', c.item.id, '--json']));
    expect(shown2.feedback).toMatchObject({ worth_it: true });

    // A person accepts it at the terminal: now the rule is in force.
    const approved = await p.approve(third.proposal.pending_approval.id);
    expect(approved.code, approved.err).toBe(0);
    const after = await readValuePolicy(p.h.home);
    expect(after.revision).toBe(1);
    expect(after.policy.rules).toEqual([{ id: 'feedback_buy', when: { kind: 'buy' }, operator_from: 55 }]);
    const later = await decidedThread(p, 'front', 57);
    expect(later.outcome.outcome).toBe('operator');
  });

  it('a mark needs a decided outcome, and the rating stays operator-only', async () => {
    const p = await policyHome();
    const res = await p.h.run(['value', 'mark', 'studio', 'thread', 'th-none', '--worth-it', 'yes', '--json']);
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/no decided outcome/);
    expect(valueFeedbackMarkOperation.scopes).toEqual(['write']);
    expect(valueFeedbackMarkOperation.scopes).not.toContain('read');
  });

  it('two marks, mixed signals or marks the policy already honours propose nothing', () => {
    let i = 0;
    const m = (score: number, worthIt: boolean, outcome: 'assistant' | 'operator', kind: RequestKind = 'hire') => {
      i += 1;
      return {
        slug: 'studio',
        item: { kind: 'thread', channel: 'channel.gmail', id: `th-x${i}` },
        worthIt,
        outcome,
        score,
        kind,
        source: 'mail',
        eventType: '',
        ratingVersion: 1,
        policyRevision: 0,
        markedAt: new Date(0).toISOString(),
      } satisfies FeedbackMark;
    };
    expect(proposeFromMarks(DEFAULT_VALUE_POLICY, [m(50, true, 'assistant'), m(52, true, 'assistant')])).toBeNull();
    const mixed = [
      m(50, true, 'assistant'),
      m(52, true, 'assistant'),
      m(54, true, 'assistant'),
      m(80, false, 'operator'),
      m(82, false, 'operator'),
      m(84, false, 'operator'),
    ];
    expect(proposeFromMarks(DEFAULT_VALUE_POLICY, mixed)).toBeNull();
    // Operator calls marked not worth it raise the kind's threshold above the highest of them.
    const raised = proposeFromMarks(DEFAULT_VALUE_POLICY, mixed.slice(3));
    expect(raised?.changes).toEqual([
      { kind: 'hire', direction: 'raise', operatorFrom: 85, marks: 3, ruleId: 'feedback_hire' },
    ]);
    // A kind's own rule is replaced rather than a second one added.
    const withRule = {
      ...DEFAULT_VALUE_POLICY,
      rules: [{ id: 'hire_rule', when: { kind: 'hire' as const }, operator_from: 75 }],
    };
    const replaced = proposeFromMarks(withRule, mixed.slice(3));
    expect(replaced?.policy.rules).toEqual([{ id: 'hire_rule', when: { kind: 'hire' }, operator_from: 85 }]);
  });
});

describe('S21.21 an improve setting of auto still leaves a value policy proposal waiting for a person', () => {
  it('with every improve kind on auto, the proposal is pending and the policy unchanged', async () => {
    const p = await policyHome();
    for (const kind of AUTO_KINDS) {
      const set = await p.h.run(['settings', 'set', 'studio', `improve.auto.${kind}`, 'auto'], {
        confirm: async () => true,
      });
      expect(set.code, set.err).toBe(0);
    }
    const items = [await decidedThread(p, 'studio', 61), await decidedThread(p, 'studio', 63)];
    items.push(await decidedThread(p, 'studio', 66));
    let last: { proposal: { pending_approval: { id: string } } | null } = { proposal: null };
    for (const t of items) last = await mark(p, 'studio', t.item.id, 'yes');
    expect(last.proposal?.pending_approval.id).toEqual(expect.any(String));

    const shown = await policyShow(p);
    expect(shown.revision).toBe(0);
    expect(shown.policy).toEqual(DEFAULT_VALUE_POLICY);
    expect(shown.pending.map((x: { id: string }) => x.id)).toEqual([last.proposal?.pending_approval.id]);
    for (const t of items) expect((await readValueOutcome(p.h.home, 'studio', t.item))?.outcome).toBe('assistant');
  });
});
