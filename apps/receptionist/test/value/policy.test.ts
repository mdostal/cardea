// s21-value-policy (PANT-3403, D117): the operator's value policy decides each rated item's outcome and the
// role and assistant that take it. Pure code over fixed values; invented slugs and items only.
//
//   S21.6  the default policy and the fixture set give each item its expected outcome and pair
//   S21.8  once the daily limit is reached, a new high-value item is over the limit and not given to the assistant
//   S21.9  a stale base revision on apply is rejected and audited
import { describe, expect, it } from 'vitest';
import { DEFAULT_VALUE_POLICY, decide, type ItemFacts, TOGETHER_FROM_OFFERED } from '../../src/value/policy.js';
import {
  applyValuePolicy,
  decideValueOutcome,
  readValueOutcome,
  readValuePolicy,
} from '../../src/value/policy-store.js';
import { bandOf, rate } from '../../src/value/rate.js';
import { DAY, policyHome, rated, WED } from './policy-support.js';

const facts = (over: Partial<ItemFacts> = {}): ItemFacts => ({
  item: 'booking',
  source: 'booking',
  eventType: 'intro-30',
  at: WED,
  load: { day: 0, week: 0 },
  ...over,
});

describe('S21.6 the default policy decides the fixture set', () => {
  it('ships 70 and up to the operator, everything under to the assistant, and no together band', () => {
    expect(DEFAULT_VALUE_POLICY.bands).toEqual([
      { from: 70, outcome: 'operator' },
      { from: 0, outcome: 'assistant' },
    ]);
    expect(DEFAULT_VALUE_POLICY.limits).toMatchObject({ per_day: null, per_week: null, blocks: [] });
    expect(bandOf(70)).toBe('operator');
    expect(bandOf(69)).toBe('assistant');
    expect(bandOf(0)).toBe('assistant');
    expect(TOGETHER_FROM_OFFERED).toBe(45);
  });

  it('gives each fixture item its expected outcome and pair', async () => {
    const p = await policyHome();
    const fixtures = [
      // [what, rating, slug, expected]
      ['strong booking', rated(88), 'front', { outcome: 'operator', pair: null, waits: false }],
      ['at the line', rated(70), 'front', { outcome: 'operator', pair: null }],
      [
        'just under',
        rated(69, { kind: 'advice' }),
        'front',
        { outcome: 'assistant', pair: { role: 'front', assistant: 'front' } },
      ],
      // A low number never declines: it goes to the assistant.
      [
        'weak pitch',
        rated(8, { kind: 'pitch_to_us' }),
        'studio',
        { outcome: 'assistant', pair: { role: 'studio', assistant: 'studio' } },
      ],
      ['scam hold', rated(90, { hold: 'decline_hold' }), 'front', { outcome: 'decline_hold', pair: null, waits: true }],
      ['thin strong', rated(80, { thin: true }), 'front', { outcome: 'operator', waits: true }],
      [
        'strong thread',
        rated(75, { item: { kind: 'thread', channel: 'channel.gmail', id: 't-1' } }),
        'front',
        { outcome: 'operator', pair: null },
      ],
    ] as const;
    for (const [what, rating, slug, expected] of fixtures) {
      const facts =
        rating.item.kind === 'thread'
          ? { source: 'mail' as const, eventType: '', at: null }
          : { source: 'booking' as const, eventType: 'intro-30', at: WED };
      const { outcome } = await decideValueOutcome(p.h.home, slug, rating, facts);
      expect(outcome, what).toMatchObject(expected);
      expect(outcome.policyRevision, what).toBe(0);
    }
    const weak = await readValueOutcome(p.h.home, 'studio', fixtures[3][1].item);
    expect(weak?.notes).toEqual(['no_research_yet']);
    expect(weak?.by).toBe('band:0');
  });

  it('a together band the operator switches on runs as the operator taking the call, with the note', () => {
    const policy = {
      ...DEFAULT_VALUE_POLICY,
      bands: [
        { from: 70, outcome: 'operator' as const },
        { from: TOGETHER_FROM_OFFERED, outcome: 'together' as const },
        { from: 0, outcome: 'assistant' as const },
      ],
    };
    const d = decide(policy, { score: 50, thin: false, hold: null, kind: 'advice' }, facts());
    expect(d).toMatchObject({ outcome: 'together', by: 'band:45' });
    expect(d.notes).toContain('sit_in_not_built');
    expect(decide(policy, { score: 44, thin: false, hold: null, kind: 'advice' }, facts()).outcome).toBe('assistant');
  });

  it('a per-kind rule matches exactly and either fixes the outcome or moves the operator threshold', () => {
    const policy = {
      ...DEFAULT_VALUE_POLICY,
      rules: [
        { id: 'partners', when: { kind: 'partner' as const }, outcome: 'operator' as const },
        { id: 'linkedin', when: { source: 'linkedin' as const }, operator_from: 90 },
      ],
    };
    const low = { score: 10, thin: false, hold: null, kind: 'partner' as const };
    expect(decide(policy, low, facts())).toMatchObject({ outcome: 'operator', by: 'rule:partners' });
    const li = { score: 80, thin: false, hold: null, kind: 'buy' as const };
    expect(decide(policy, li, facts({ item: 'thread', source: 'linkedin', at: null }))).toMatchObject({
      outcome: 'assistant',
      by: 'rule:linkedin',
    });
    // Not linkedin: the bands as shipped.
    expect(decide(policy, li, facts())).toMatchObject({ outcome: 'operator', by: 'band:70' });
  });

  it('the points come from the policy: a changed weight changes the number, and nothing else does', () => {
    const facts = [{ fact: 'brief_company_found' as const, source: 'brief' as const, ref: 'brief:1', label: 'x' }];
    const base = rate({ facts, kind: 'buy' } as never);
    const tuned = rate({ facts, kind: 'buy' } as never, {
      ...DEFAULT_VALUE_POLICY,
      weights: { brief_company_found: 30 },
    });
    expect(tuned.score - base.score).toBe(20);
  });
});

describe('S21.8 the calendar limits', () => {
  it('once the daily limit is reached, a new high-value item is over the limit and not given to the assistant', async () => {
    const p = await policyHome();
    await applyValuePolicy(p.h.home, {
      baseRevision: 0,
      policy: { ...DEFAULT_VALUE_POLICY, limits: { ...DEFAULT_VALUE_POLICY.limits, per_day: 1 } },
      approvalId: 'apr_test_limits',
    });
    const at = { source: 'booking' as const, eventType: 'intro-30' };
    const first = await decideValueOutcome(p.h.home, 'front', rated(85), { ...at, at: WED });
    expect(first.outcome).toMatchObject({ outcome: 'operator', overLimit: false, policyRevision: 1 });

    // Same day, another receptionist: the limit is install-wide.
    const second = await decideValueOutcome(p.h.home, 'studio', rated(95), { ...at, at: WED + 3_600_000 });
    expect(second.outcome).toMatchObject({ outcome: 'operator', overLimit: true, waits: true, pair: null });
    expect(second.outcome.notes).toContain('over_day_limit');

    // An assistant item does not count, and the next day has room again.
    await decideValueOutcome(p.h.home, 'front', rated(20), { ...at, at: WED + 1_000 });
    const nextDay = await decideValueOutcome(p.h.home, 'front', rated(80), { ...at, at: WED + DAY });
    expect(nextDay.outcome).toMatchObject({ outcome: 'operator', overLimit: false });
  });

  it('the weekly limit and a block mark the item over the limit the same way', () => {
    const policy = {
      ...DEFAULT_VALUE_POLICY,
      limits: {
        zone: 'UTC',
        per_day: null,
        per_week: 3,
        blocks: [{ days: ['wed' as const], from: '09:00', to: '12:00' }],
      },
    };
    const high = { score: 90, thin: false, hold: null, kind: 'buy' as const };
    const week = decide(policy, high, facts({ at: WED + DAY, load: { day: 0, week: 3 } }));
    expect(week).toMatchObject({ outcome: 'operator', overLimit: true });
    expect(week.notes).toContain('over_week_limit');
    const block = decide(policy, high, facts({ at: WED }));
    expect(block).toMatchObject({ outcome: 'operator', overLimit: true });
    expect(block.notes).toContain('in_block');
  });
});

describe('S21.9 a proposal applies only against the active revision', () => {
  const tighter = {
    ...DEFAULT_VALUE_POLICY,
    bands: [
      { from: 80, outcome: 'operator' },
      { from: 0, outcome: 'assistant' },
    ],
  };
  const looser = {
    ...DEFAULT_VALUE_POLICY,
    bands: [
      { from: 60, outcome: 'operator' },
      { from: 0, outcome: 'assistant' },
    ],
  };

  it('shows revision 0 as shipped, and a proposal is pending until a person approves it', async () => {
    const p = await policyHome();
    const shown = JSON.parse(await p.ok(['value', 'policy', 'show', '--json']));
    expect(shown).toMatchObject({ revision: 0, approved_at: null, pending: [] });
    expect(shown.policy.bands).toEqual(DEFAULT_VALUE_POLICY.bands);

    const res = await p.propose(0, tighter);
    expect(res.err).toBe('');
    const body = JSON.parse(res.out);
    expect(body).toMatchObject({ status: 'pending', revision: 0 });
    expect((await readValuePolicy(p.h.home)).revision).toBe(0);
    expect(JSON.parse(await p.ok(['value', 'policy', 'show', '--json'])).pending).toHaveLength(1);

    expect((await p.approve(body.pending_approval.id)).code).toBe(0);
    const now = await readValuePolicy(p.h.home);
    expect(now.revision).toBe(1);
    expect(now.policy.bands[0]).toEqual({ from: 80, outcome: 'operator' });
  });

  it('a stale base revision on apply is rejected and audited, and nothing changes', async () => {
    const p = await policyHome();
    const a = JSON.parse((await p.propose(0, tighter, 'apply')).out).pending_approval.id as string;
    const b = JSON.parse((await p.propose(0, looser)).out).pending_approval.id as string;
    expect((await p.approve(a)).code).toBe(0);
    const late = await p.approve(b);
    expect(late.code).not.toBe(0);
    expect(late.err).toMatch(/revision/i);
    const now = await readValuePolicy(p.h.home);
    expect(now.revision).toBe(1);
    expect(now.policy.bands[0]).toEqual({ from: 80, outcome: 'operator' });
    expect(
      await p.registry(
        "select approval_id, rejected_reason, operation from system_audit where kind = 'approval_rejected'",
      ),
    ).toEqual([{ approval_id: b, rejected_reason: 'stale', operation: 'value.policy.apply' }]);
    expect(await p.registry(`select status from approvals where id = '${b}'`)).toEqual([{ status: 'refused' }]);
  });

  it('a proposal against a revision that is not active is refused at once', async () => {
    const p = await policyHome();
    const res = await p.propose(3, tighter);
    expect(res.err).toMatch(/revision 3/);
    expect(await p.registry('select id from approvals')).toEqual([]);
  });
});
